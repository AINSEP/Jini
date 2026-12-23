import { isDeepStrictEqual } from 'node:util';
import { realpath } from 'node:fs/promises';
import { PERSONAL_TOOL_APPROVAL_TIMEOUT_MS } from '@jini-ai/core';
import type { LiveBinding } from '@jini-ai/core/contracts/agents/live-chat-session';
import { askDeleteApproval, withinWorkspace, type DeleteApprovalProposal, type DeleteScope } from './delete-approval.js';
import { createNativeDeleteHook, nativeProposal } from './native-delete-hook.js';
import { executeNativeWithPolicy, type NativeOperation } from './native-delete-policy.js';

type Entry = { id: string; operation: NativeOperation; provisionalShellCwd?: true };
type Group = { entries: Entry[]; sealed?: boolean; answer?: Promise<Map<string, DeleteApprovalProposal | undefined>> };
type Proposal = DeleteApprovalProposal;

function combine(proposals: Proposal[]): Proposal {
  const targets = proposals.flatMap(p => p.mode === 'targets' ? p.targets : []);
  const commands = proposals.filter(p => p.mode === 'raw-command');
  if (!commands.length) return { mode: 'targets', targets };
  if (proposals.length === 1) return commands[0]!;
  // The raw card must show every operand, including siblings whose paths were resolved.
  const lines = proposals.map(p => p.mode === 'raw-command' ? JSON.stringify({ cwd: p.cwd, command: p.command })
    : JSON.stringify(p.targets.map(t => ({ path: t.realPath, source: t.source }))));
  return { mode: 'raw-command', cwd: commands[0]!.cwd, command: lines.join('\n'), reason: 'Multiple native operations' };
}

function covered(directory: string, proposal: Proposal) {
  // A command's working directory says nothing about its actual delete targets.
  if (proposal.mode === 'raw-command') return false;
  return proposal.targets.every(t => t.realPath !== directory && withinWorkspace(directory, t.realPath));
}

export function deleteTurn({ runId, cwd }: LiveBinding['input'], { nativeDeleteApproval }: LiveBinding['staged']) {
  if (nativeDeleteApproval) return new NativeDeleteTurn(nativeDeleteApproval, runId, cwd);
}

/** A native CLI can release or refuse a whole invocation, never a rewritten subset. */
export class NativeDeleteTurn {
  private readonly lifetime = new AbortController();
  private readonly messages = new Map<string, Group>();
  private readonly groups = new Map<string, Group>();
  private readonly grants = new Set<string>();

  constructor(private readonly port: DeleteScope['port'], private readonly turnId: string, readonly cwd: string | undefined) {}

  end() { this.lifetime.abort(); }

  observe(entries: Entry[], messageId: unknown) {
    if (!entries.length) return;
    // Some streams emit one block per frame. Only join blocks with the same message id,
    // and never append a new operation to a card that has already been shown.
    const known = typeof messageId === 'string' ? this.messages.get(messageId) : undefined;
    const group: Group = known && !known.sealed ? known : { entries: [] };
    if (typeof messageId === 'string') this.messages.set(messageId, group);
    for (const entry of entries) {
      if (this.groups.has(entry.id)) continue;
      group.entries.push(entry);
      this.groups.set(entry.id, group);
    }
  }

  private async review(proposals: Proposal[], scope: DeleteScope, fresh = false) {
    const remaining = fresh ? proposals : proposals.filter(p => ![...this.grants].some(directory => covered(directory, p)));
    if (!remaining.length) return;
    const proposal = combine(remaining);
    const answer = await askDeleteApproval(proposal, scope);
    if (proposal.mode === 'raw-command') return;
    const directory = answer.allowDirectoryForTurn;
    if (!directory || !remaining.some(p => covered(directory, p))) return;
    // External paths get an individual card. They never extend the workspace grant.
    if (withinWorkspace(await realpath(scope.workspaceRoot), directory) && await realpath(directory) === directory && !scope.signal.aborted) {
      this.grants.add(directory);
    }
  }

  private async reviewGroup(group: Group, scope: DeleteScope) {
    const snapshots = new Map(await Promise.all(group.entries.map(async ({ id, operation }) =>
      [id, await nativeProposal(operation, scope)] as const)));
    await this.review([...snapshots.values()].filter(p => p !== undefined), scope);
    return snapshots;
  }

  private async reviewMovedShell(entry: Entry | undefined, operation: NativeOperation, proposal: Proposal, scope: DeleteScope) {
    if (!entry?.provisionalShellCwd || entry.operation.kind !== 'shell') return;
    if (operation.kind !== 'shell' || operation.command !== entry.operation.command) {
      return { approved: false, reason: 'Delete request changed' };
    }
    if (await realpath(operation.cwd) === await realpath(entry.operation.cwd)) return;
    // The hook is authoritative about its own shell. Other calls in the message
    // may run in a different directory and cannot share this corrected approval.
    await this.review([proposal], scope, true);
    return { approved: true };
  }

  private async authorize(id: string, group: Group | undefined, operation: NativeOperation, proposal: Proposal, scope: DeleteScope) {
    const entry = group?.entries.find(candidate => candidate.id === id);
    const moved = await this.reviewMovedShell(entry, operation, proposal, scope);
    if (moved) return moved;
    if (!group || group.entries.length === 1) {
      await this.review([proposal], scope);
    } else {
      group.answer ??= this.reviewGroup(group, scope);
      // Serial siblings can arrive long after the card. Match both arguments and revisions.
      if (!isDeepStrictEqual((await group.answer).get(id), proposal)) return { approved: false, reason: 'Delete request changed' };
    }
    return { approved: true };
  }

  private takeGroup(id: string) {
    const group = this.groups.get(id);
    this.groups.delete(id);
    if (group) group.sealed = true;
    return group;
  }

  async decide(id: string, operation: NativeOperation, cancelled?: AbortSignal): Promise<string | undefined> {
    if (!this.cwd) return 'No workspace for this delete request';
    const signal = AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(PERSONAL_TOOL_APPROVAL_TIMEOUT_MS),
      ...(cancelled ? [cancelled] : [])]);
    const scope = { port: this.port, workspaceRoot: this.cwd, turnId: this.turnId, signal, allowExternalTargets: true };
    const batch = this.takeGroup(id);
    const port: DeleteScope['port'] = {
      ...(this.port.validatePath ? { validatePath: (path, root) => this.port.validatePath!(path, root) } : {}),
      requestApproval: proposal => this.authorize(id, batch, operation, proposal, scope),
    };
    // The CLI owns execution. Wait for every revision check before releasing its original call.
    let released = false;
    const outcomes = await executeNativeWithPolicy({ operation, execute: async () => { released = true; } },
      { deleteApproval: createNativeDeleteHook({ ...scope, port }, { wholeCall: true }) });
    if (signal.aborted) return 'Delete approval cancelled';
    if (released) return undefined;
    return outcomes[0]?.reason ?? 'Delete approval unavailable';
  }
}
