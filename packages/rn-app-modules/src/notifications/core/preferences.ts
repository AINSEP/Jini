/**
 * @file Default and validated preference values for the in-app inbox.
 *
 * These are notification preferences behind the module's own port, not a general settings
 * ledger: the host persists them however it likes and the module only compares a revision.
 */
import type { NotificationPreferences, NotificationPreferencesValue } from './contracts.js';
import { NotificationInputError } from './errors.js';

/** Defaults for a member who has never saved preferences. Revision 0 means "nothing stored". */
export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferences = Object.freeze({
  revision: 0,
  inbox: Object.freeze({ unreadOnly: false }),
});

/**
 * Validates a preference value and returns a frozen, canonical copy with only known fields.
 * Runs before any compare-and-set so a malformed value can never consume a revision.
 *
 * @throws {NotificationInputError} when the inbox preference is missing or not a boolean.
 * @complexity O(1).
 */
export function normalizeNotificationPreferencesValue(required: { value: NotificationPreferencesValue }): NotificationPreferencesValue {
  const inbox = required.value?.inbox;
  if (!inbox || typeof inbox !== 'object' || typeof inbox.unreadOnly !== 'boolean') {
    throw new NotificationInputError({ message: 'preferences.inbox.unreadOnly must be a boolean' });
  }
  // Rebuilt field by field: unknown keys from an untrusted caller are never persisted.
  return Object.freeze({ inbox: Object.freeze({ unreadOnly: inbox.unreadOnly }) });
}

/**
 * Copies stored preferences so a caller cannot mutate the adapter's state through the result.
 *
 * @complexity O(1).
 */
export function copyNotificationPreferences(required: { preferences: NotificationPreferences }): NotificationPreferences {
  const { revision, inbox } = required.preferences;
  return Object.freeze({ revision, inbox: Object.freeze({ unreadOnly: inbox.unreadOnly }) });
}
