import { useRef } from 'react';
import { acceptedInputsFromMessages, type AcceptedChatInput } from '../../../../core/accepted-input.js';
import type { ChatMessage } from '../../../../core/messages.js';
import { availableMessageId } from '../../../hooks/available-message-id.js';
import type { PaneEnvironment, QueuedChatInput } from './chat-pane-state.hooks.js';

const browserQueuePrefix = Symbol('browserQueuePrefix');

/** One opaque snapshot per conversation. A null write deletes the slot. */
export interface ChatQueueStoragePort {
  readonly [browserQueuePrefix]?: string;
  read(input: { conversationId: string }): string | null;
  write(input: { conversationId: string; value: string | null }): void;
  /** Optional serialization across clients that share this storage. Invoke apply exactly once under the lock. */
  update?(input: { conversationId: string; apply: (current: string | null) => string | null }): void | Promise<void>;
}

/** Opt in per host. Access is lazy because reading localStorage itself can throw.
 * Hosts serving several users in one browser must give each user a distinct prefix. */
export function createBrowserChatQueueStorage({ prefix = 'chat.queue.v1:' }: { prefix?: string } = {}): ChatQueueStoragePort {
  const storage: ChatQueueStoragePort = {
    [browserQueuePrefix]: prefix,
    read({ conversationId }) {
      // Re-throw access errors so hydration can distinguish blocked storage from an empty slot.
      return window.localStorage.getItem(prefix + conversationId);
    },
    write({ conversationId, value }) {
      try {
        if (value === null) window.localStorage.removeItem(prefix + conversationId);
        else window.localStorage.setItem(prefix + conversationId, value);
      } catch {
        // A quota or privacy setting must never prevent an in-memory send.
      }
    },
    update({ conversationId, apply }) {
      const updateSlot = () => {
        const key = prefix + conversationId;
        const current = window.localStorage.getItem(key);
        writeChangedSlot({ storage, conversationId, current, next: apply(current) });
      };
      // Local synchronous operations serialize in one realm; Web Locks extend that to tabs.
      const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
      if (locks) return locks.request(prefix + conversationId, updateSlot);
      updateSlot();
    },
  };
  return storage;
}

/** An inline browser adapter keeps its owner while the storage prefix is unchanged. */
export function useQueueStorageOwner(storage: ChatQueueStoragePort | undefined) {
  const key = storage?.[browserQueuePrefix] ?? storage;
  const owner = useRef({ key, storage });
  if (owner.current.key !== key) owner.current = { key, storage };
  return owner.current.storage;
}

function restoredInput(value: unknown, seen: Set<string>): QueuedChatInput[] {
  if (!value || typeof value !== 'object') return [];
  const { id, text, names, count } = value as Record<string, unknown>;
  if (typeof id !== 'string' || !id || seen.has(id) || typeof text !== 'string' || !text.trim()) return [];
  seen.add(id);
  // Storage can be edited outside the composer, so recovery restores no typed or ownership claim: only live
  // input sets them. A stored queue never restores access to staged files or folders either.
  return [{ id, text, attachments: [], restored: true, needsReattach: fileNames(names), ...redaction(count) }];
}

function fileNames(names: unknown): string[] {
  return Array.isArray(names) ? names.filter((name): name is string => typeof name === 'string') : [];
}

function redaction(count: unknown) {
  return typeof count === 'number' && Number.isSafeInteger(count) && count > 0
    ? { secretRedaction: { secretRedacted: true as const, count } } : {};
}

export function readQueue(storage: ChatQueueStoragePort, conversationId: string): QueuedChatInput[] | null {
  try {
    const snapshot: unknown = JSON.parse(storage.read({ conversationId }) ?? '[]');
    const seen = new Set<string>();
    return Array.isArray(snapshot) ? snapshot.flatMap(value => restoredInput(value, seen)) : null;
  } catch {
    // The pane can still chat in memory. Only a readable slot establishes a write baseline.
    return null;
  }
}

/** Keep storage identity separate when the transcript already owns an imported id. */
export function reconcileRestoredQueueIds(restored: QueuedChatInput[], messages: readonly ChatMessage[], local: QueuedChatInput[]) {
  const delivered = deliveredQueueEntries(restored, messages);
  const occupied = new Set([...messages, ...local].map(input => input.id));
  const reserved = new Set([...occupied, ...restored.map(input => input.id)]);
  const inputs = restored.flatMap(input => {
    if (delivered.has(input.id)) return [];
    if (!occupied.has(input.id)) return [input];
    const id = availableMessageId(input.id, reserved);
    reserved.add(id);
    return [{ ...input, id, storedId: input.id }];
  });
  return { inputs, delivered };
}

export function deliveredQueueEntries(restored: readonly QueuedChatInput[], messages: readonly ChatMessage[]) {
  const delivered = new Map<string, string>();
  const recovered = restored.filter(input => input.restored);
  if (recovered.length === 0) return delivered;
  const accepted = acceptedIdentities(messages);
  for (const input of recovered) {
    const id = savedQueueId(input);
    if (accepted.has(acceptedIdentity(id, input.text))) delivered.set(id, input.text);
  }
  return delivered;
}

/** Every id and text an accepted send left in the transcript. A joined send has one new bubble id and
 * keeps the queued ids in its receipts. The pane inserts a speculative user bubble before the transport
 * accepts the run, so a pending message does not count. */
function acceptedIdentities(messages: readonly ChatMessage[]): ReadonlySet<string> {
  return new Set(messages.filter(message => !message.inputPending).flatMap(message => [
    ...(message.role === 'user' ? [acceptedIdentity(message.id, message.content)] : []),
    ...acceptedInputsFromMessages({ messages: [message] }).flatMap(receiptIdentities),
  ]));
}

function receiptIdentities(input: AcceptedChatInput & { storedId?: unknown }): string[] {
  const storedIds = typeof input.storedId === 'string' ? [input.storedId] : [];
  return [input.id, ...(input.aliases ?? []), ...storedIds].map(id => acceptedIdentity(id, input.text));
}

function acceptedIdentity(id: string, text: string): string {
  return JSON.stringify([id, text]);
}

export function savedQueueId(input: Pick<QueuedChatInput, 'id' | 'storedId'>): string {
  return input.storedId ?? input.id;
}

function queueEntry(input: QueuedChatInput, pending: Map<string, string[]>) {
  return {
    id: savedQueueId(input), text: input.text, count: input.secretRedaction?.count,
    ...(input.leadingCommandTyped === true ? { leadingCommandTyped: true } : {}),
    ...(input.allTextOwn === true ? { allTextOwn: true } : {}),
    names: input.needsReattach ?? [...input.attachments.map(file => file.name),
      ...(input.folders ?? []).map(folder => folder.split(/[\\/]/).filter(Boolean).at(-1)),
      ...(pending.get(input.id) ?? [])],
  };
}

/** Apply this pane's own additions, changes and removals to the latest snapshot. */
export function writeQueue(storage: ChatQueueStoragePort, conversationId: string, previous: QueuedChatInput[],
  inputs: QueuedChatInput[], pending: Map<string, string[]>): void {
  // Live receipts already belong to the running turn. Restoring one would offer a second send.
  const before = new Map(previous.filter(input => input.liveMessageId === undefined).map(input => [savedQueueId(input), input]));
  const after = new Map(inputs.filter(input => input.liveMessageId === undefined).map(input => [savedQueueId(input), input]));
  const removed = new Set([...before.keys()].filter(id => !after.has(id)));
  const changed = [...after.values()].filter(input => before.get(savedQueueId(input)) !== input);
  if (removed.size === 0 && changed.length === 0) return;
  updateQueueEntries(storage, conversationId, entries => {
    for (const id of removed) removeSnapshot(entries, id, before.get(id)!.text);
    for (const input of changed) {
      const id = savedQueueId(input);
      // An update to a previously saved row must not resurrect another pane's removal.
      if (entries.has(id) || !before.has(id)) entries.set(id, queueEntry(input, pending));
    }
  });
}

/** Capture the hydrated scope before awaiting transport so settlement cannot cross storage owners. */
export function hydratedQueueScope(state: PaneEnvironment['state'], options: PaneEnvironment['options']) {
  const scope = state.hydratedQueueRef.current;
  return scope?.id === options.conversationId && scope?.storage === options.queueStorage ? scope : undefined;
}

/** Acceptance belongs to the dispatch scope even if its pane has switched or unmounted. */
export function removeStoredQueueIds(storage: ChatQueueStoragePort, conversationId: string, inputs: readonly Pick<QueuedChatInput, 'id' | 'storedId' | 'text'>[]): void {
  removeDeliveredQueueEntries(storage, conversationId, new Map(inputs.map(input => [savedQueueId(input), input.text])));
}

function removeSnapshot(entries: Map<string, unknown>, id: string, text: string): void {
  const current = entries.get(id) as { text?: unknown } | undefined;
  if (current?.text === text) entries.delete(id);
}

/** Recheck the text under the storage lock before removing a delivered snapshot. */
export function removeDeliveredQueueEntries(storage: ChatQueueStoragePort, conversationId: string, delivered: ReadonlyMap<string, string>) {
  if (!delivered.size) return;
  updateQueueEntries(storage, conversationId, entries => {
    for (const [id, text] of delivered) removeSnapshot(entries, id, text);
  });
}

function updateQueueEntries(storage: ChatQueueStoragePort, conversationId: string, update: (entries: Map<string, unknown>) => void): void {
  const apply = (current: string | null) => {
    const saved: unknown = JSON.parse(current ?? '[]');
    if (!Array.isArray(saved)) return current;
    const entries = new Map<string, unknown>(saved.filter(entry => typeof entry?.id === 'string').map(entry => [entry.id, entry]));
    update(entries);
    return entries.size ? JSON.stringify([...entries.values()]) : null;
  };
  try {
    if (storage.update) {
      void Promise.resolve(storage.update({ conversationId, apply })).catch(() => undefined);
      return;
    }
    const current = storage.read({ conversationId });
    writeChangedSlot({ storage, conversationId, current, next: apply(current) });
  } catch {
    // Storage remains best effort. Never write a delta over an unreadable snapshot.
  }
}

function writeChangedSlot({ storage, conversationId, current, next }: {
  storage: ChatQueueStoragePort; conversationId: string; current: string | null; next: string | null;
}): void {
  if (current !== next) storage.write({ conversationId, value: next });
}
