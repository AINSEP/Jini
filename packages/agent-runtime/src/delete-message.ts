import { errorMessageOf } from '@jini-ai/core/primitives';
import { realpath, stat } from 'node:fs/promises';
import { withinWorkspace, askDeleteApproval, assertDeleteFresh, DeleteApprovalError, resolveDeleteTarget,
  type DeleteScope, type ResolvedDeleteTarget } from './delete-approval.js';

export interface DeleteCall { readonly name: string; readonly input: unknown }
export interface DeleteBinding extends DeleteScope {
  /** Explicit null means non-delete. Throw on malformed or unknown operations. */
  paths(call: DeleteCall): readonly string[] | null;
  /** Construct the validated tool's single-target arguments, preserving any required options. */
  singleInput(call: DeleteCall, realPath: string): Record<string, unknown>;
  /**
   * For tools that must delete all their paths in one operation. After approval every path is
   * rechecked and the original call runs once with its own input; `singleInput` is not used. If
   * any path fails the recheck, nothing runs. An executor rejection propagates unchanged.
   */
  readonly wholeCall?: boolean;
}
export interface DeleteOutcome {
  readonly path: string;
  readonly status: 'deleted' | 'missing' | 'fingerprint-changed' | 'error' | 'cancelled';
  readonly code?: string;
  readonly reason?: string;
}

export function failure(error: unknown, path = ''): DeleteOutcome {
  if (!(error instanceof DeleteApprovalError)) return { path, status: 'error', code: 'ERROR' };
  let status: DeleteOutcome['status'] = 'error';
  if (error.code === 'CANCELLED') status = 'cancelled';
  if (error.code === 'CHANGED') status = 'fingerprint-changed';
  // DeleteApprovalError text is composed by this package (code, path, plain reason) for the caller.
  // This response returns the authored refusal to the caller.
  return { path: error.path || path, status, code: error.code, reason: errorMessageOf({ error }) };
}

/** `context` is passed only in whole-call mode, so the tool can skip a second approval prompt. */
export type DeleteExecutor = (input: Record<string, unknown>, context?: { readonly approved: true }) => Promise<void>;
export type DeleteAction = (execute: DeleteExecutor) => Promise<DeleteOutcome[]>;

async function runItem(target: ResolvedDeleteTarget, binding: DeleteBinding, execute: DeleteExecutor, args: Record<string, unknown>): Promise<DeleteOutcome> {
  const path = target.requestedPath;
  try {
    await assertDeleteFresh(target, binding);
    // A missing proposal never authorizes removing something created later.
    if (!target.exists) return { path, status: 'missing' };
    await execute(args);
    return { path, status: 'deleted' };
  } catch (error) {
    return failure(error, path);
  }
}

async function prepareCall(call: DeleteCall, binding: DeleteBinding) {
  const paths = binding.paths(call);
  if (paths === null) return null;
  // An empty or malformed extraction must not fall through to ordinary dispatch.
  if (!Array.isArray(paths) || !paths.length) throw new DeleteApprovalError('INVALID_PATH', '', 'Expected delete paths');
  // Copied before any await so a later mutation cannot change what was approved.
  const original = binding.wholeCall
    ? structuredClone({ name: call.name, input: call.input, paths: [...paths] }) : undefined;
  const items = [];
  for (const requestedPath of paths) {
    const target = await resolveDeleteTarget({ requestedPath, source: { kind: 'mcp', tool: call.name } }, binding);
    items.push({ target, args: original ? {} : structuredClone(binding.singleInput(call, target.realPath)) });
  }
  return { original, items };
}

type PreparedCall = NonNullable<Awaited<ReturnType<typeof prepareCall>>>;

function approvalProposal(groups: readonly (PreparedCall | null)[]) {
  const targets = groups.flatMap(group => group?.items.map(item => item.target) ?? []);
  const calls = groups.flatMap(group => group?.original ?? []);
  return { mode: 'targets' as const, targets, ...(calls.length ? { calls } : {}) };
}

async function staleOutcomes(items: PreparedCall['items'], binding: DeleteBinding): Promise<DeleteOutcome[] | null> {
  const failed = new Map<number, DeleteOutcome>();
  for (const [index, { target }] of items.entries()) {
    try {
      await assertDeleteFresh(target, binding);
    } catch (error) {
      failed.set(index, failure(error, target.requestedPath));
    }
  }
  if (!failed.size) return null;
  return items.map(({ target }, index) => failed.get(index) ?? {
    path: target.requestedPath, status: 'cancelled', code: 'CHANGED',
    reason: 'Not run: another path in this call failed the recheck',
  });
}

async function runWholeCall({ original, items }: PreparedCall, binding: DeleteBinding, execute: DeleteExecutor) {
  const stale = await staleOutcomes(items, binding);
  if (stale) return stale;
  await execute(original!.input as Record<string, unknown>, { approved: true });
  return items.map(({ target }): DeleteOutcome => ({ path: target.requestedPath, status: target.exists ? 'deleted' : 'missing' }));
}

async function runEachPath({ items }: PreparedCall, binding: DeleteBinding, execute: DeleteExecutor) {
  const outcomes = [];
  for (const item of items) outcomes.push(await runItem(item.target, binding, execute, item.args));
  return outcomes;
}

function consumeOnce(group: PreparedCall, binding: DeleteBinding): DeleteAction {
  const run = group.original ? runWholeCall : runEachPath;
  // Consume once even when the caller retries after a partial failure.
  let used = false;
  return async execute => {
    if (used) return [failure(new DeleteApprovalError('DENIED', '', 'Already consumed'))];
    used = true;
    return run(group, binding, execute);
  };
}

/** The caller supplies one complete assistant message. Never infer membership from timing or IDs. */
export async function prepareDeleteMessage(calls: readonly DeleteCall[], binding: DeleteBinding): Promise<(DeleteAction | null)[]> {
  try {
    const groups = await Promise.all(calls.map(call => prepareCall(call, binding)));
    const proposal = approvalProposal(groups);
    try {
      if (proposal.targets.length) await askDeleteApproval(proposal, binding);
    } catch (error) {
      // Only a denial or an unanswered card leaves independent, positively classified non-deletes runnable.
      const denied = error instanceof DeleteApprovalError && (error.code === 'DENIED' || error.code === 'EXPIRED');
      return groups.map(group => denied && group === null ? null : async () => [failure(error)]);
    }
    return groups.map(group => group ? consumeOnce(group, binding) : null);
  } catch (error) {
    // An extraction failure can leave the entire message unclassified. Refuse all calls.
    return calls.map(() => async () => [failure(error)]);
  }
}

/** Structural adapter for the MCP server, which receives individual tools/call requests. */
export function createMcpDeleteHook(binding: DeleteBinding) {
  return async (call: DeleteCall & { signal?: AbortSignal }, execute: DeleteExecutor) => {
    const signal = call.signal ? AbortSignal.any([call.signal, binding.signal]) : binding.signal;
    const [action] = await prepareDeleteMessage([call], {
      ...binding, signal, paths: c => binding.paths(c), singleInput: (c, path) => binding.singleInput(c, path),
      ...(binding.wholeCall ? { wholeCall: true } : {}),
    });
    return action === null ? null : action!(execute);
  };
}


/** Each provider invocation owns this closure, even when the host reuses its binding. */
export function bindDeleteTurn(binding: DeleteBinding, signal: AbortSignal): DeleteBinding {
  let grant: string | undefined;
  signal.addEventListener('abort', () => { grant = undefined; }, { once: true });
  const port: DeleteScope['port'] = {
    ...(binding.port.validatePath ? { validatePath: (path, root) => binding.port.validatePath!(path, root) } : {}),
    async requestApproval(proposal, context) {
      // No directory grant can describe the effects of an opaque command.
      if (proposal.mode === 'raw-command') return binding.port.requestApproval(proposal, context);
      const paths = proposal.targets.map(target => target.realPath);
      const current = grant;
      if (current && paths.every(path => path !== current && withinWorkspace(current, path))) return { approved: true };
      const answer = await binding.port.requestApproval(proposal, context);
      const directory = answer?.allowDirectoryForTurn;
      // Recheck abort after filesystem I/O so a late decision cannot revive the grant.
      if (answer?.approved === true && directory && await validGrant(directory, binding.workspaceRoot, paths) && !signal.aborted) {
        grant = directory;
      }
      return answer;
    },
  };
  return {
    ...binding, port, signal, paths: c => binding.paths(c), singleInput: (c, path) => binding.singleInput(c, path),
    ...(binding.wholeCall ? { wholeCall: true } : {}),
  };
}

async function validGrant(directory: string, root: string, paths: readonly string[]) {
  // A malformed or unrelated extension never broadens the signed-off target set.
  return withinWorkspace(await realpath(root), directory) && await realpath(directory) === directory &&
    !await sameDirectory(root, directory) &&
    paths.some(path => path !== directory && withinWorkspace(directory, path));
}

/** A grant on the root would cover the whole workspace. Compared by identity, not by spelling, so
 * letter case on a case-insensitive disk cannot disguise it. */
async function sameDirectory(left: string, right: string) {
  const [a, b] = await Promise.all([stat(left, { bigint: true }), stat(right, { bigint: true })]);
  return a.dev === b.dev && a.ino === b.ino;
}
