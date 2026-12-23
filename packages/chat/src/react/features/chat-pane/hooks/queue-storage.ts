import type { QueuedChatInput } from './chat-pane-state.hooks.js';

/** One opaque snapshot per conversation. A null write deletes the slot. */
export interface ChatQueueStoragePort {
  read(input: { conversationId: string }): string | null;
  write(input: { conversationId: string; value: string | null }): void;
}

/** Opt in per host. Access is lazy because reading localStorage itself can throw. */
export function createBrowserChatQueueStorage({ prefix = 'chat.queue.v1:' }: { prefix?: string } = {}): ChatQueueStoragePort {
  return {
    read({ conversationId }) {
      try { return window.localStorage.getItem(prefix + conversationId); }
      catch { return null; }
    },
    write({ conversationId, value }) {
      try {
        if (value === null) window.localStorage.removeItem(prefix + conversationId);
        else window.localStorage.setItem(prefix + conversationId, value);
      } catch {
        // A quota or privacy setting must never prevent an in-memory send.
      }
    },
  };
}

function restoredInput(value: unknown, seen: Set<string>): QueuedChatInput[] {
  if (!value || typeof value !== 'object') return [];
  const { id, text, names, count } = value as Record<string, unknown>;
  if (typeof id !== 'string' || !id || seen.has(id) || typeof text !== 'string' || !text.trim()) return [];
  seen.add(id);
  // Stored text cannot vouch for its author or grant access to staged files and folders.
  return [{ id, text, attachments: [], restored: true, needsReattach: fileNames(names),
    ...redaction(count) }];
}

function fileNames(names: unknown): string[] {
  return Array.isArray(names) ? names.filter((name): name is string => typeof name === 'string') : [];
}

function redaction(count: unknown) {
  return typeof count === 'number' && Number.isSafeInteger(count) && count > 0
    ? { secretRedaction: { secretRedacted: true as const, count } } : {};
}

export function readQueue(storage: ChatQueueStoragePort, conversationId: string): QueuedChatInput[] {
  try {
    const snapshot: unknown = JSON.parse(storage.read({ conversationId }) ?? 'null');
    const seen = new Set<string>();
    return Array.isArray(snapshot) ? snapshot.flatMap(value => restoredInput(value, seen)) : [];
  } catch {
    // An unreadable host slot must not block opening the conversation.
    return [];
  }
}

export function writeQueue(storage: ChatQueueStoragePort, conversationId: string, inputs: QueuedChatInput[],
  pending: Map<string, string[]>): void {
  // Live receipts already belong to the running turn. Restoring one would offer a second send.
  const entries = inputs.filter(input => input.liveMessageId === undefined).map(input => ({
    id: input.id, text: input.text, count: input.secretRedaction?.count,
    names: input.needsReattach ?? [...input.attachments.map(file => file.name),
      ...(input.folders ?? []).map(folder => folder.split(/[\\/]/).filter(Boolean).at(-1)),
      ...(pending.get(input.id) ?? [])],
  }));
  try {
    storage.write({ conversationId, value: entries.length ? JSON.stringify(entries) : null });
  } catch {
    // Custom storage is best effort too. React still owns the live queue.
  }
}

/** Acceptance belongs to the dispatch scope even if its pane has switched or unmounted. */
export function removeStoredQueueIds(storage: ChatQueueStoragePort, conversationId: string, ids: ReadonlySet<string>): void {
  try {
    const saved: unknown = JSON.parse(storage.read({ conversationId }) ?? 'null');
    if (!Array.isArray(saved)) return;
    const remaining = saved.filter(entry => !ids.has(entry?.id));
    if (remaining.length !== saved.length) {
      storage.write({ conversationId, value: remaining.length ? JSON.stringify(remaining) : null });
    }
  } catch {
    // A failed read cannot prove which other inputs own this storage slot.
  }
}
