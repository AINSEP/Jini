/**
 * @file The persistence port every notifications adapter implements.
 *
 * The port owns partition scoping and atomicity; the producer and client never enumerate
 * storage. A scoped read that misses returns `null`, never another scope's record, so no caller
 * can distinguish "absent" from "belongs to someone else".
 */
import type { ListPage } from '@jini-ai/core/list-page';
import type { InboxItem, NotificationPreferences, NotificationPreferencesValue, NotificationScope } from './contracts.js';

/** The one recorded producer result for an event id. It carries no raw template variables. */
export interface StoredNotificationEvent {
  readonly eventId: string;
  /** Irreversible identity from the host digest; equal only for an exact replay. */
  readonly digest: string;
  readonly itemId: string;
}

/**
 * `created` wrote the item and event; `replayed` returns the first recorded result unchanged.
 * A store throws `NotificationEventConflictError` instead when the event id exists with another
 * digest.
 */
export interface AppendNotificationEventResult {
  readonly status: 'created' | 'replayed';
  readonly event: StoredNotificationEvent;
}

/** The outcome of one atomic mark-read: the first read timestamp survives repeats. */
export interface MarkReadRecord {
  readonly readAt: string;
  readonly changed: boolean;
}

/**
 * A scoped notifications store.
 *
 * Implementations must:
 * - partition every lookup by the full scope (app, environment, member), never creating state on
 *   a read;
 * - make `appendEvent`, `markRead` and `compareAndSetPreferences` atomic;
 * - keep the first event result for an exact replay and refuse a conflicting reuse;
 * - refuse an item id that already exists in the partition instead of replacing it;
 * - keep the first read timestamp when an item is marked read again;
 * - return stable keyset pages bounded by the requested limit;
 * - return snapshots (or frozen records), never live references into stored state.
 */
export interface NotificationsStore {
  /** The recorded event for this scope, or `null`. */
  readEvent(required: { scope: NotificationScope; eventId: string }): Promise<StoredNotificationEvent | null>;
  /** Atomically records the event and its inbox item exactly once. */
  appendEvent(required: {
    scope: NotificationScope;
    eventId: string;
    digest: string;
    item: InboxItem;
  }): Promise<AppendNotificationEventResult>;
  /** One stable page of this scope's inbox, newest first. */
  listInbox(required: { scope: NotificationScope; limit: number; cursor: string | null }): Promise<ListPage<InboxItem>>;
  /** Marks one item read atomically; `null` when it is not visible in this scope. */
  markRead(required: { scope: NotificationScope; itemId: string; readAt: string }): Promise<MarkReadRecord | null>;
  /** This scope's preferences, or the defaults at revision 0. Never creates a scope. */
  readPreferences(required: { scope: NotificationScope }): Promise<NotificationPreferences>;
  /**
   * One atomic compare-and-set. Validates its inputs first, writes only when the stored revision
   * equals `expectedRevision`, then returns the new revision. Otherwise throws
   * `RecordVersionConflictError` and writes nothing.
   */
  compareAndSetPreferences(required: {
    scope: NotificationScope;
    expectedRevision: number;
    value: NotificationPreferencesValue;
  }): Promise<NotificationPreferences>;
}
