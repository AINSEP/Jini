/**
 * @file The member-scoped client: everything a member device may do, and nothing else.
 *
 * The scope is fixed when the client is created. No method takes an app, environment or member
 * argument, so a synthetic app or member cannot address another partition by construction.
 */
import type { ListPage } from '@jini-ai/core/list-page';
import { parseListPageRequest } from '@jini-ai/core/list-page';
import type { Clock } from '@jini-ai/core/primitives';
import { nowIso } from '@jini-ai/core/primitives';
import type {
  InboxItem, MarkReadReceipt, NotificationPreferences, NotificationPreferencesValue, NotificationScope,
} from './contracts.js';
import { NotificationInputError, NotificationNotFoundError } from './errors.js';
import { INBOX_DEFAULT_PAGE_SIZE, INBOX_MAX_PAGE_SIZE } from './limits.js';
import { normalizeNotificationPreferencesValue } from './preferences.js';
import { normalizeNotificationScope } from './scope.js';
import type { NotificationsStore } from './store.js';

/** `cursor` is the previous page's `nextCursor`, unchanged. */
export interface ListInboxRequest {
  readonly limit?: number;
  readonly cursor?: string | null;
}

/** The member-facing surface. Every method is scoped to the client's own partition. */
export interface NotificationsClient {
  readonly scope: Readonly<NotificationScope>;
  /** Newest first; `nextCursor` is `null` on the last page. */
  listInbox(required?: ListInboxRequest): Promise<ListPage<InboxItem>>;
  /** Idempotent: a second call returns the first read timestamp with `changed: false`. */
  markRead(required: { itemId: string }): Promise<MarkReadReceipt>;
  getPreferences(): Promise<NotificationPreferences>;
  /**
   * Compare-and-set; a stale revision throws Jini's `RecordVersionConflictError`
   * (`VERSION_CONFLICT`) and writes nothing. See `/notifications/core`'s error docs for catch
   * behavior.
   */
  setPreferences(required: { value: NotificationPreferencesValue; expectedRevision: number }): Promise<NotificationPreferences>;
}

/** What a client needs from its host: one store, one fixed scope and a clock. */
export interface NotificationsClientDependencies {
  readonly store: NotificationsStore;
  readonly scope: NotificationScope;
  readonly clock: Clock;
}

function requiredRevision({ value }: { value: number }): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new NotificationInputError({ message: 'expectedRevision must be a non-negative integer' });
  return value;
}

/**
 * Creates a member-scoped client. The returned `scope` is the validated, frozen partition; it is
 * informational and is never accepted back as an argument.
 *
 * @example
 * const client = createNotificationsClient({ store, scope: memberScope, clock });
 * const page = await client.listInbox({ limit: 20 });
 * @complexity O(1) construction; each call delegates once to the store.
 */
export function createNotificationsClient(required: NotificationsClientDependencies): NotificationsClient {
  const scope = normalizeNotificationScope({ scope: required.scope });
  return {
    scope,
    async listInbox(request: ListInboxRequest = {}): Promise<ListPage<InboxItem>> {
      const page = parseListPageRequest(
        { value: { limit: request.limit, cursor: request.cursor } },
        { defaultLimit: INBOX_DEFAULT_PAGE_SIZE, maxLimit: INBOX_MAX_PAGE_SIZE },
      );
      return required.store.listInbox({ scope, limit: page.limit, cursor: page.cursor });
    },
    async markRead(request: { itemId: string }): Promise<MarkReadReceipt> {
      if (typeof request.itemId !== 'string' || request.itemId.trim().length === 0) throw new NotificationInputError({ message: 'itemId must be a non-empty string' });
      const itemId = request.itemId.trim();
      const record = await required.store.markRead({ scope, itemId, readAt: nowIso({ clock: required.clock }) });
      // The same refusal for absent and foreign ids keeps the other partitions unobservable.
      if (!record) throw new NotificationNotFoundError({ itemId });
      return Object.freeze({ itemId, readAt: record.readAt, changed: record.changed });
    },
    getPreferences(): Promise<NotificationPreferences> {
      return required.store.readPreferences({ scope });
    },
    async setPreferences(request: { value: NotificationPreferencesValue; expectedRevision: number }): Promise<NotificationPreferences> {
      // Validation stays first and keeps its typed error, but `async` makes a synchronous throw
      // reject the returned Promise instead of escaping a caller that only awaited it.
      const value = normalizeNotificationPreferencesValue({ value: request.value });
      const expectedRevision = requiredRevision({ value: request.expectedRevision });
      return required.store.compareAndSetPreferences({ scope, expectedRevision, value });
    },
  };
}
