/**
 * @file A deterministic in-memory notifications store for previews and contract tests.
 *
 * Every mutating method validates, reads, decides and writes in one synchronous turn (no
 * `await` between the check and the write), which is the atomicity a single-threaded JavaScript
 * runtime offers. A durable adapter must provide the same guarantees with a transaction.
 *
 * Stored and returned records are frozen snapshots. A JavaScript caller mutating a returned row
 * throws in strict mode instead of silently corrupting stored state.
 */
import type { ListPage } from '@jini-ai/core/list-page';
import { decodeListCursor, pageFromArray } from '@jini-ai/core/list-page';
import { RecordVersionConflictError } from '@jini-ai/core/optimistic-concurrency';
import type {
  InboxItem, NotificationPreferences, NotificationPreferencesValue, NotificationScope,
} from '../core/contracts.js';
import { NotificationEventConflictError, NotificationIdCollisionError, NotificationInputError } from '../core/errors.js';
import { INBOX_MAX_PAGE_SIZE } from '../core/limits.js';
import {
  copyNotificationPreferences, DEFAULT_NOTIFICATION_PREFERENCES, normalizeNotificationPreferencesValue,
} from '../core/preferences.js';
import { normalizeNotificationScope, notificationScopeKey } from '../core/scope.js';
import type {
  AppendNotificationEventResult, MarkReadRecord, NotificationsStore, StoredNotificationEvent,
} from '../core/store.js';

interface ScopeState {
  readonly items: Map<string, InboxItem>;
  readonly events: Map<string, StoredNotificationEvent>;
  /** Monotonic insertion order per item; string ids must never decide same-millisecond order. */
  readonly sequences: Map<string, number>;
  nextSequence: number;
  preferences: NotificationPreferences | undefined;
}

function emptyScope(): ScopeState {
  return { items: new Map(), events: new Map(), sequences: new Map(), nextSequence: 0, preferences: undefined };
}

/** Explicit fields, frozen: no extra keys and no live reference escapes. */
function snapshotItem({ item }: { item: InboxItem }): InboxItem {
  return Object.freeze({
    itemId: item.itemId, eventId: item.eventId, category: item.category,
    title: item.title, body: item.body, createdAt: item.createdAt, readAt: item.readAt,
  });
}

function snapshotEvent({ event }: { event: StoredNotificationEvent }): StoredNotificationEvent {
  return Object.freeze({ eventId: event.eventId, digest: event.digest, itemId: event.itemId });
}

function requiredText({ value, field }: { value: unknown; field: string }): string {
  if (typeof value !== 'string') throw new NotificationInputError({ message: `${field} must be a non-empty string` });
  const trimmed = value.trim();
  if (trimmed.length === 0) throw new NotificationInputError({ message: `${field} must be a non-empty string` });
  return trimmed;
}

/**
 * The digest is opaque: a blank value is refused, but a nonblank value is kept byte for byte.
 * Trimming it here would turn a padded digest that the producer accepts into a replay conflict.
 */
function requiredOpaque({ value, field }: { value: unknown; field: string }): string {
  if (typeof value !== 'string' || value.trim().length === 0) throw new NotificationInputError({ message: `${field} must be a non-empty string` });
  return value;
}

function requiredInstant({ value, field }: { value: unknown; field: string }): string {
  const text = requiredText({ value, field });
  if (Number.isNaN(Date.parse(text))) throw new NotificationInputError({ message: `${field} must be an ISO timestamp` });
  return text;
}

function boundedLimit({ limit }: { limit: number }): number {
  if (!Number.isSafeInteger(limit) || limit < 1) throw new NotificationInputError({ message: 'limit must be a positive integer' });
  return Math.min(limit, INBOX_MAX_PAGE_SIZE);
}

function boundedRevision({ value }: { value: number }): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new NotificationInputError({ message: 'expectedRevision must be a non-negative integer' });
  return value;
}

/**
 * One synchronous atomic append over an explicit partition of the factory's state map.
 *
 * Validates, then looks up a prior event for replay, before ever calling `writeState`. The digest
 * is compared byte for byte (it is opaque), and the accepted canonical item id goes into the row,
 * the sequence index and the returned event together, with no `await` in between.
 *
 * @complexity O(1) map operations.
 */
function appendEventToState(required: {
  scope: NotificationScope;
  eventId: string;
  digest: string;
  item: InboxItem;
  readState: (args: { scope: NotificationScope }) => ScopeState | undefined;
  writeState: (args: { scope: NotificationScope }) => ScopeState;
}): AppendNotificationEventResult {
  const id = requiredText({ value: required.eventId, field: 'eventId' });
  const identity = requiredOpaque({ value: required.digest, field: 'digest' });
  const { item } = required;
  if (!item || typeof item !== 'object') throw new NotificationInputError({ message: 'item must be an inbox item' });
  const itemId = requiredText({ value: item.itemId, field: 'item.itemId' });
  if (item.eventId !== id) throw new NotificationInputError({ message: 'item.eventId must match the event id' });
  const createdAt = requiredInstant({ value: item.createdAt, field: 'item.createdAt' });

  const existing = required.readState({ scope: required.scope })?.events.get(id);
  if (existing) {
    if (existing.digest !== identity) throw new NotificationEventConflictError({ eventId: id });
    return { status: 'replayed', event: snapshotEvent({ event: existing }) };
  }
  const state = required.writeState({ scope: required.scope });
  // A colliding generator must never replace another event's item.
  if (state.items.has(itemId)) throw new NotificationIdCollisionError({ itemId });
  // The row carries the accepted canonical id, never a caller's raw pad: the key, the sequence
  // and the receipt already use it, so a direct appendEvent stays addressable by markRead.
  const stored = snapshotItem({ item: { ...item, itemId, eventId: id, createdAt } });
  const event = Object.freeze({ eventId: id, digest: identity, itemId });
  state.items.set(itemId, stored);
  state.sequences.set(itemId, state.nextSequence);
  state.nextSequence += 1;
  state.events.set(id, event);
  return { status: 'created', event: snapshotEvent({ event }) };
}

/**
 * Creates an empty in-memory store. Scopes are fully isolated: one store instance can hold two
 * apps, two members and every environment without an item ever crossing partitions.
 *
 * @example
 * const store = createInMemoryNotificationsStore();
 * const client = createNotificationsClient({ store, scope, clock });
 * @complexity O(1) per mutation; O(n log n) per inbox page over that scope's items.
 */
export function createInMemoryNotificationsStore(): NotificationsStore {
  const scopes = new Map<string, ScopeState>();
  /** Reads never allocate: an unknown partition stays absent. */
  function readState({ scope }: { scope: NotificationScope }): ScopeState | undefined {
    return scopes.get(notificationScopeKey({ scope }));
  }
  function writeState({ scope }: { scope: NotificationScope }): ScopeState {
    const key = notificationScopeKey({ scope });
    let state = scopes.get(key);
    if (!state) { state = emptyScope(); scopes.set(key, state); }
    return state;
  }
  return {
    async readEvent({ scope: rawScope, eventId }): Promise<StoredNotificationEvent | null> {
      const scope = normalizeNotificationScope({ scope: rawScope });
      const id = requiredText({ value: eventId, field: 'eventId' });
      const event = readState({ scope })?.events.get(id);
      return event === undefined ? null : snapshotEvent({ event });
    },
    async appendEvent({ scope: rawScope, eventId, digest, item }): Promise<AppendNotificationEventResult> {
      // Normalization rejects outside the helper; the append itself stays one synchronous turn.
      const scope = normalizeNotificationScope({ scope: rawScope });
      return appendEventToState({ scope, eventId, digest, item, readState, writeState });
    },
    async listInbox({ scope: rawScope, limit, cursor }): Promise<ListPage<InboxItem>> {
      const scope = normalizeNotificationScope({ scope: rawScope });
      const state = readState({ scope });
      const key = notificationScopeKey({ scope });
      const bounded = boundedLimit({ limit });
      const pageCursor = cursor ?? null;
      const cursorList = { list: 'notifications-inbox' };
      // A cursor carries its partition: resuming another scope's page is refused, not silently empty.
      if (pageCursor !== null && decodeListCursor({ cursor: pageCursor, shape: ['string', 'number'] }, cursorList)[0] !== key) {
        throw new NotificationInputError({ message: 'invalid cursor: it belongs to another notification scope' });
      }
      const rows = state === undefined ? [] : [...state.items.values()];
      return pageFromArray({
        rows,
        limit: bounded,
        cursor: pageCursor,
        positionOf: row => [key, -(state?.sequences.get(row.itemId) ?? 0)],
        shape: ['string', 'number'],
      }, cursorList);
    },
    async markRead({ scope: rawScope, itemId, readAt }): Promise<MarkReadRecord | null> {
      const scope = normalizeNotificationScope({ scope: rawScope });
      const id = requiredText({ value: itemId, field: 'itemId' });
      const at = requiredInstant({ value: readAt, field: 'readAt' });
      const state = readState({ scope });
      const item = state?.items.get(id);
      if (!state || !item) return null;
      if (item.readAt !== null) return { readAt: item.readAt, changed: false };
      state.items.set(id, snapshotItem({ item: { ...item, readAt: at } }));
      return { readAt: at, changed: true };
    },
    async readPreferences({ scope: rawScope }): Promise<NotificationPreferences> {
      const scope = normalizeNotificationScope({ scope: rawScope });
      return copyNotificationPreferences({ preferences: readState({ scope })?.preferences ?? DEFAULT_NOTIFICATION_PREFERENCES });
    },
    async compareAndSetPreferences({ scope: rawScope, expectedRevision, value }): Promise<NotificationPreferences> {
      const scope = normalizeNotificationScope({ scope: rawScope });
      // Inputs are validated before any revision comparison can report a conflict.
      const expected = boundedRevision({ value: expectedRevision });
      const normalized: NotificationPreferencesValue = normalizeNotificationPreferencesValue({ value });
      const current = readState({ scope })?.preferences ?? DEFAULT_NOTIFICATION_PREFERENCES;
      if (current.revision !== expected) {
        throw new RecordVersionConflictError({
          recordKind: 'notification preferences',
          recordId: notificationScopeKey({ scope }),
          expectedVersion: expected,
          currentVersion: current.revision,
        });
      }
      const state = writeState({ scope });
      const next: NotificationPreferences = Object.freeze({
        revision: current.revision + 1, inbox: Object.freeze({ unreadOnly: normalized.inbox.unreadOnly }),
      });
      state.preferences = next;
      return copyNotificationPreferences({ preferences: next });
    },
  };
}
