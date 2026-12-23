import type { Frame } from '@jini-ai/core/contracts/agents/live-chat-session';
import { classifyDeleteShell, type NativeOperation } from '../../native-delete-policy.js';
import type { NativeDeleteTurn } from '../../native-delete-turn.js';

/** The kind arrives as an object, a string or a flat `type`, depending on the CLI version. */
function changeKind({ kind, type }: { kind?: { type?: unknown } | null; type?: unknown }): unknown {
  return kind?.type ?? kind ?? type;
}

function patchChanges(value: unknown) {
  if (!Array.isArray(value) || !value.length) return;
  const paths: string[] = [];
  let edits = false;
  for (const change of value) {
    if (typeof change?.path !== 'string') return;
    switch (changeKind(change)) {
      case 'delete': paths.push(change.path); break;
      case 'add':
      case 'update': edits = true; break;
      default: return;
    }
  }
  return { paths, edits };
}

function permitsOrdinaryWork(policy: unknown) {
  // These policies allow the ordinary sandboxed attempt without prompting.
  // Untrusted and unknown policies cannot establish that permission.
  return policy === 'never' || policy === 'on-request' || policy === 'on-failure'
    || (typeof policy === 'object' && policy !== null && 'granular' in policy && !!policy.granular);
}

function requestsAdditionalAuthority({ kind, reason, additionalPermissions, networkApprovalContext,
  proposedNetworkPolicyAmendments, grantRoot }: Frame) {
  // Older requests may carry the permission justification only as prose.
  if (typeof reason === 'string' && reason.trim()) return true;
  if (kind != null && kind !== 'command') return true;
  if (additionalPermissions != null || networkApprovalContext != null) return true;
  if (grantRoot != null) return true;
  return Array.isArray(proposedNetworkPolicyAmendments)
    ? proposedNetworkPolicyAmendments.length > 0 : proposedNetworkPolicyAmendments != null;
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

  async approve(method: unknown, params: Frame, launchPolicy: unknown) {
    const id = String(params.itemId ?? '');
    const type = method === 'item/fileChange/requestApproval' ? 'fileChange' : 'commandExecution';
    const item = this.items.get(id);
    if (item && item.type !== type) return false;
    this.items.delete(id);
    // Inspect both frames independently so request fields cannot mask an escalation.
    if ([params, item].some(frame => frame && requestsAdditionalAuthority(frame))) return false;
    const request: Frame = { ...item, ...params, type };
    const ordinary = permitsOrdinaryWork(launchPolicy);
    if (type === 'fileChange') return this.approvePatch(id, request, ordinary);
    return this.approveCommand(id, request, ordinary);
  }

  private async approveCommand(id: string, request: Frame, ordinary: boolean) {
    if (typeof request.command !== 'string') return false;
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
