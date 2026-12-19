/**
 * @file Scope validation and the canonical partition key every adapter uses.
 *
 * The key is JSON of the three fields in a fixed order, so `app A / live / member 1` and
 * `app A / test / member 1` can never collide by string concatenation.
 */
import type { NotificationsEnvironment, NotificationScope } from './contracts.js';
import { NotificationInputError } from './errors.js';

const ENVIRONMENTS: readonly NotificationsEnvironment[] = ['test', 'live', 'preview'];

/** Ids are trimmed so `" app "` and `"app"` cannot become two look-alike partitions. */
function normalizedId({ value, field }: { value: unknown; field: string }): string {
  if (typeof value !== 'string') throw new NotificationInputError({ message: `${field} must be a non-empty string` });
  const trimmed = value.trim();
  if (trimmed.length === 0) throw new NotificationInputError({ message: `${field} must be a non-empty string` });
  return trimmed;
}

/**
 * Validates a scope, trims its ids and returns a frozen copy.
 *
 * @throws {NotificationInputError} when an id is blank or the environment is unknown.
 * @complexity O(1).
 */
export function normalizeNotificationScope(required: { scope: NotificationScope }): NotificationScope {
  const { environment } = required.scope;
  const appId = normalizedId({ value: required.scope.appId, field: 'scope.appId' });
  const memberId = normalizedId({ value: required.scope.memberId, field: 'scope.memberId' });
  if (!ENVIRONMENTS.includes(environment)) throw new NotificationInputError({ message: `scope.environment must be one of ${ENVIRONMENTS.join(', ')}` });
  return Object.freeze({ appId, environment, memberId });
}

/**
 * The storage partition for a scope. Always call it on a normalized scope.
 *
 * @example notificationScopeKey({ scope: { appId: 'a', environment: 'preview', memberId: 'm' } });
 * @complexity O(1).
 */
export function notificationScopeKey(required: { scope: NotificationScope }): string {
  const { appId, environment, memberId } = required.scope;
  return JSON.stringify([appId, environment, memberId]);
}
