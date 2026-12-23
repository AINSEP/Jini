import type { Frame } from '@jini-ai/core/contracts/agents/live-chat-session';
import { classifyDeleteShell, type NativeOperation } from '../../native-delete-policy.js';
import type { NativeDeleteTurn } from '../../native-delete-turn.js';

function deletedPaths(value: unknown) {
  if (!Array.isArray(value)) return [];
  const paths: string[] = [];
  for (const change of value) {
    if (!change) return [];
    const kind = change.kind?.type ?? change.kind ?? change.type;
    // A file approval releases the entire patch. A delete card cannot approve unrelated edits.
    if (kind !== 'delete' || typeof change.path !== 'string') return [];
    paths.push(change.path);
  }
  return paths;
}

function requestsAdditionalAuthority({ kind, reason, additionalPermissions, networkApprovalContext,
  proposedExecpolicyAmendment, proposedNetworkPolicyAmendments }: Frame) {
  // Older requests may carry the permission justification only as prose.
  if (typeof reason === 'string' && reason.trim()) return true;
  if (kind != null && kind !== 'command') return true;
  if (additionalPermissions != null || networkApprovalContext != null || proposedExecpolicyAmendment != null) return true;
  return Array.isArray(proposedNetworkPolicyAmendments)
    ? proposedNetworkPolicyAmendments.length > 0 : proposedNetworkPolicyAmendments != null;
}

function operation(item: Frame, cwd: string): NativeOperation | undefined {
  if (item.type === 'fileChange') {
    const paths = deletedPaths(item.changes);
    if (paths.length) return { kind: 'native', tool: 'fileChange', paths };
  }
  if (item.type !== 'commandExecution' || typeof item.command !== 'string') return;
  // This approval port only describes deletion. It cannot authorize an expanded permission request.
  if (requestsAdditionalAuthority(item)) return;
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
    const op = operation(item, this.turn.cwd ?? '');
    if (op) this.turn.observe([{ id: item.id, operation: op }], params.messageId ?? item.messageId);
  }

  async approve(method: unknown, params: Frame) {
    const id = String(params.itemId ?? '');
    const type = method === 'item/fileChange/requestApproval' ? 'fileChange' : 'commandExecution';
    const item = this.items.get(id);
    if (item && item.type !== type) return false;
    this.items.delete(id);
    if (type === 'commandExecution' && item && requestsAdditionalAuthority(item)) return false;
    const op = operation({ ...item, ...params, type }, this.turn.cwd ?? '');
    return !!op && !await this.turn.decide(id, op);
  }

  end() { this.turn.end(); }
}
