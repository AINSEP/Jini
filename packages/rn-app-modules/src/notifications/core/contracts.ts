/**
 * @file Public notification contracts shared by the trusted producer, the member-scoped client
 * and every persistence adapter.
 *
 * Nothing here names a provider or a transport. This first slice delivers the in-app inbox and a
 * persisted in-app preference only; external channels wait for their real provider bindings.
 */

/**
 * The deployment partition of a record.
 *
 * `preview` is the synthetic fixture's own partition. A preview fake refuses `test` and `live`
 * scopes, so it can never be pointed at a host's real data.
 */
export type NotificationsEnvironment = 'test' | 'live' | 'preview';

/**
 * The full partition of every notification record: app, environment and member.
 *
 * A client is constructed with one scope and can never widen it per call. Two scopes that differ
 * in any field are separate namespaces even when they share a store instance.
 */
export interface NotificationScope {
  readonly appId: string;
  readonly environment: NotificationsEnvironment;
  readonly memberId: string;
}

/** The persisted in-app inbox preference. Unread-only hides read items from the view. */
export interface NotificationInboxPreferences {
  readonly unreadOnly: boolean;
}

/** The mutable part of a member's notification preferences. */
export interface NotificationPreferencesValue {
  readonly inbox: NotificationInboxPreferences;
}

/** A member's preferences plus the revision a compare-and-set write must name. */
export interface NotificationPreferences extends NotificationPreferencesValue {
  readonly revision: number;
}

/** One rendered inbox entry. Content is resolved by the producer, never by the client. */
export interface InboxItem {
  readonly itemId: string;
  readonly eventId: string;
  readonly category: string;
  readonly title: string;
  readonly body: string;
  readonly createdAt: string;
  readonly readAt: string | null;
}

/** The producer's answer. `replayed` is true when the event id was already recorded. */
export interface NotifyReceipt {
  readonly itemId: string;
  readonly eventId: string;
  readonly replayed: boolean;
}

/** The client's answer to marking one item read. `changed` is false on a repeat call. */
export interface MarkReadReceipt {
  readonly itemId: string;
  readonly readAt: string;
  readonly changed: boolean;
}
