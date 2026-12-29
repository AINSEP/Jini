import { isDeepStrictEqual } from 'node:util';
import type { Frame } from '@jini-ai/core/contracts/agents/live-chat-session';
import { classifyDeleteShell, type NativeOperation } from '../../native-delete-policy.js';
import type { NativeDeleteTurn } from '../../native-delete-turn.js';

function patchChangeKind({ kind, type }: Frame): unknown {
  const nested = typeof kind === 'object' && kind !== null && 'type' in kind ? kind.type : undefined;
  return nested ?? kind ?? type;
}

function patchChanges(value: unknown) {
  if (!Array.isArray(value) || !value.length) return;
  const paths: string[] = [];
  let edits = false;
  for (const change of value) {
    if (typeof change?.path !== 'string') return;
    switch (patchChangeKind(change)) {
      case 'delete': paths.push(change.path); break;
      case 'add':
      case 'update': edits = true; break;
      default: return;
    }
  }
  return { paths, edits };
}

function permitsOrdinaryWork(policy: unknown) {
  // These policies allow the ordinary sandboxed attempt without prompting. When nobody set one,
  // Codex only asks because this session turned asking on for delete cards, so ordinary work runs.
  // An explicit `untrusted` or unrecognised policy cannot establish that permission.
  return policy == null || policy === 'never' || policy === 'on-request' || policy === 'on-failure'
    || (typeof policy === 'object' && policy !== null && 'granular' in policy && !!policy.granular);
}

function requestsAdditionalAuthority({ kind, reason, additionalPermissions, networkApprovalContext,
  proposedNetworkPolicyAmendments, grantRoot, sandboxPermissions }: Frame) {
  // Older requests may carry the permission justification only as prose.
  if (typeof reason === 'string' && reason.trim()) return true;
  if (kind != null && kind !== 'command') return true;
  if (additionalPermissions != null || networkApprovalContext != null) return true;
  if (grantRoot != null || requestsSandboxOverride(sandboxPermissions)) return true;
  return Array.isArray(proposedNetworkPolicyAmendments)
    ? proposedNetworkPolicyAmendments.length > 0 : proposedNetworkPolicyAmendments != null;
}

function requestsSandboxOverride(value: unknown) {
  return value != null && value !== 'use_default';
}

function deleteOperation(item: Frame, cwd: string): NativeOperation | undefined {
  if (item.type === 'fileChange') {
    const changes = patchChanges(item.changes);
    if (changes?.paths.length) return { kind: 'native', tool: 'fileChange', paths: changes.paths };
  }
  if (item.type !== 'commandExecution' || typeof item.command !== 'string') return;
  if (classifyDeleteShell(item.command).mode === 'pass') return;
  return { kind: 'shell', command: item.command, cwd: typeof item.cwd === 'string' ? item.cwd : cwd };
}

function matchingField(announced: unknown, requested: unknown) {
  return announced == null || requested == null || isDeepStrictEqual(announced, requested);
}

function announcedDetailsMatch(item: Frame, params: Frame) {
  if (item.type === 'fileChange') return matchingField(item.changes, params.changes);
  return matchingField(item.command, params.command);
}

function approvalDetails(item: Frame | undefined, params: Frame, type: string): Frame | undefined {
  if (requestsAdditionalAuthority(params)) return;
  // Inspect both frames so request fields cannot mask an escalation or replace the announced action.
  if (!item) return { ...params, type };
  if (requestsAdditionalAuthority(item) || !announcedDetailsMatch(item, params)) return;
  return { ...item, ...params, type, command: params.command ?? item.command, changes: params.changes ?? item.changes };
}

/** The request may carry only an item id. Use details announced on this owner turn alone. */
export class DeleteRequests {
  private readonly items = new Map<string, Frame>();

  constructor(private readonly turn: NativeDeleteTurn) {}

  observe(method: unknown, params: Frame) {
    const item = params.item as Frame | undefined;
    if (typeof item?.id !== 'string') return;
    if (method === 'item/completed') return void this.items.delete(item.id);
    if (method !== 'item/started' || !['fileChange', 'commandExecution'].includes(String(item.type))) return;
    this.items.set(item.id, item);
    const op = requestsAdditionalAuthority(item) ? undefined : deleteOperation(item, this.turn.cwd ?? '');
    if (op) this.turn.observe([{ id: item.id, operation: op }], params.messageId ?? item.messageId);
  }

  async approve(method: unknown, params: Frame, { launchPolicy, readOnly }: { launchPolicy: unknown; readOnly: boolean }) {
    const id = String(params.itemId ?? '');
    const type = method === 'item/fileChange/requestApproval' ? 'fileChange' : 'commandExecution';
    const item = this.items.get(id);
    if (item && item.type !== type) return false;
    this.items.delete(id);
    const request = approvalDetails(item, params, type);
    if (!request) return false;
    const ordinary = permitsOrdinaryWork(launchPolicy);
    if (type === 'fileChange') return this.approvePatch(id, request, ordinary && !readOnly);
    return this.approveCommand(id, request, ordinary);
  }

  private async approveCommand(id: string, request: Frame, ordinary: boolean) {
    if (typeof request.command !== 'string' || !request.command.trim()) return false;
    const op = deleteOperation(request, this.turn.cwd ?? '');
    return op ? !await this.turn.decide(id, op) : ordinary;
  }

  private async approvePatch(id: string, request: Frame, ordinary: boolean) {
    const changes = patchChanges(request.changes);
    if (!changes) return false;
    if (!changes.paths.length) return ordinary;
    // A file approval releases the entire patch. The card decides only the deletes.
    const refused = await this.turn.decide(id, { kind: 'native', tool: 'fileChange', paths: changes.paths });
    return !refused && (!changes.edits || ordinary);
  }

  end() { this.turn.end(); }
}
