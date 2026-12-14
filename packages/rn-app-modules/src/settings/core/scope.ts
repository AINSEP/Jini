/**
 * @file Scope validation and the canonical partition key every cached decision and cursor uses.
 *
 * The key is JSON of the four fields in a fixed order, so `app A / live / member 1` and
 * `app A / test / member 1` can never collide by string concatenation.
 */
import type { SettingsEnvironment, SettingsScope } from './contracts.js';
import { SettingsInputError } from './errors.js';

const ENVIRONMENTS: readonly SettingsEnvironment[] = ['test', 'live', 'preview'];

/** Ids are trimmed so `" app "` and `"app"` cannot become two look-alike partitions. */
function normalizedId(required: { value: unknown; field: string }): string {
  if (typeof required.value !== 'string') throw new SettingsInputError({ message: `${required.field} must be a non-empty string` });
  const trimmed = required.value.trim();
  if (trimmed.length === 0) throw new SettingsInputError({ message: `${required.field} must be a non-empty string` });
  return trimmed;
}

/**
 * Validates a scope, trims its ids and returns a frozen copy.
 *
 * @throws {SettingsInputError} when an id is blank or the environment is unknown.
 * @complexity O(1).
 */
export function normalizeSettingsScope(required: { scope: SettingsScope }): SettingsScope {
  const { environment } = required.scope;
  if (!ENVIRONMENTS.includes(environment)) throw new SettingsInputError({ message: `scope.environment must be one of ${ENVIRONMENTS.join(', ')}` });
  return Object.freeze({
    appId: normalizedId({ value: required.scope.appId, field: 'scope.appId' }),
    environment,
    workspaceId: normalizedId({ value: required.scope.workspaceId, field: 'scope.workspaceId' }),
    actorId: normalizedId({ value: required.scope.actorId, field: 'scope.actorId' }),
  });
}

/**
 * The partition for a normalized scope. Always call it on a normalized scope.
 *
 * @example settingsScopeKey({ scope: { appId: 'a', environment: 'preview', workspaceId: 'w', actorId: 'p' } });
 * @complexity O(1).
 */
export function settingsScopeKey(required: { scope: SettingsScope }): string {
  const { appId, environment, workspaceId, actorId } = required.scope;
  return JSON.stringify([appId, environment, workspaceId, actorId]);
}
