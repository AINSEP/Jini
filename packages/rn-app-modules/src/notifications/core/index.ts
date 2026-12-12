/**
 * @file Universal notifications contract, producer and member client.
 *
 * This entry has no React, React Native, Expo or Node built-in import. It is safe for a server,
 * a worker, a test and a native host's non-UI code.
 */
export type {
  InboxItem, MarkReadReceipt, NotificationInboxPreferences, NotificationPreferences,
  NotificationPreferencesValue, NotificationScope, NotificationsEnvironment, NotifyReceipt,
} from './contracts.js';
export {
  NOTIFICATIONS_NOT_FOUND, NOTIFICATION_EVENT_CONFLICT, NOTIFICATION_ID_COLLISION,
  NOTIFICATION_INPUT_INVALID, NOTIFICATION_TEMPLATE_FAILED,
  NotificationEventConflictError, NotificationIdCollisionError, NotificationInputError,
  NotificationNotFoundError, NotificationsError, NotificationTemplateError,
} from './errors.js';
// The one Jini-owned refusal outside NotificationsError. Catch it alongside the module's own
// errors (or branch on code VERSION_CONFLICT); it carries expectedVersion and currentVersion.
export { RecordVersionConflictError, VERSION_CONFLICT_CODE } from '@jini-ai/core/optimistic-concurrency';
export { normalizeNotificationScope, notificationScopeKey } from './scope.js';
export {
  copyNotificationPreferences, DEFAULT_NOTIFICATION_PREFERENCES, normalizeNotificationPreferencesValue,
} from './preferences.js';
export type { NotificationContent, NotificationEventDigest, NotificationTemplateSource } from './template.js';
export type {
  AppendNotificationEventResult, MarkReadRecord, NotificationsStore, StoredNotificationEvent,
} from './store.js';
export { createNotificationProducer } from './producer.js';
export type { NotificationProducer, NotificationProducerDependencies, NotifyRequest } from './producer.js';
export { createNotificationsClient } from './client.js';
export type { ListInboxRequest, NotificationsClient, NotificationsClientDependencies } from './client.js';
export { INBOX_DEFAULT_PAGE_SIZE, INBOX_MAX_PAGE_SIZE } from './limits.js';
export { visibleInboxItems } from './inbox.js';
