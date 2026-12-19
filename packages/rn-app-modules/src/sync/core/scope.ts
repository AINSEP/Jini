/**
 * @file Scope, grant and cursor validation plus the canonical partition key.
 *
 * Actor, target, app and environment are validated separately and kept as separate fields. The
 * partition key is JSON of the four fields in a fixed order, so no two different scopes can ever
 * collide by string concatenation.
 */
import type { SyncGrant, SyncScope } from './contracts.js';
import { SyncInputError } from './errors.js';

/** Ids are trimmed and must be non-empty, so `" a "` and `"a"` cannot become look-alike scopes. */
function requiredId({ value, field }: { value: unknown; field: string }): string {
  if (typeof value !== 'string') throw new SyncInputError({ message: `${field} must be a non-empty string` });
  const trimmed = value.trim();
  if (trimmed.length === 0) throw new SyncInputError({ message: `${field} must be a non-empty string` });
  return trimmed;
}

/** A grant epoch is a positive safe integer; it is never reused for a scope. */
function requiredEpoch({ value }: { value: unknown }): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw new SyncInputError({ message: 'grant.epoch must be a positive integer' });
  }
  return value;
}

/**
 * Validates a scope, trims its ids and returns a frozen copy with each field kept separate.
 *
 * @throws {SyncInputError} when any field is blank or not a string.
 * @complexity O(1).
 */
export function normalizeSyncScope(required: { scope: SyncScope }): SyncScope {
  const { scope } = required;
  return Object.freeze({
    appId: requiredId({ value: scope.appId, field: 'scope.appId' }),
    environment: requiredId({ value: scope.environment, field: 'scope.environment' }),
    actorId: requiredId({ value: scope.actorId, field: 'scope.actorId' }),
    targetId: requiredId({ value: scope.targetId, field: 'scope.targetId' }),
  });
}

/**
 * Validates a grant and returns a frozen copy of its normalized scope and epoch.
 *
 * @complexity O(1).
 */
export function normalizeSyncGrant(required: { grant: SyncGrant }): SyncGrant {
  return Object.freeze({
    scope: normalizeSyncScope({ scope: required.grant.scope }),
    epoch: requiredEpoch({ value: required.grant.epoch }),
  });
}

/**
 * The storage partition for a scope. Always call it on a normalized scope.
 *
 * @example syncScopeKey({ scope: { appId: 'a', environment: 'test', actorId: 'u', targetId: 't' } });
 * @complexity O(1).
 */
export function syncScopeKey(required: { scope: SyncScope }): string {
  const { appId, environment, actorId, targetId } = required.scope;
  return JSON.stringify([appId, environment, actorId, targetId]);
}

/**
 * True when two scopes name the same partition. Every field must match; actor and target are
 * compared independently so swapping them is a different scope, not the same one.
 *
 * @complexity O(1).
 */
export function sameSyncScope({ left, right }: { left: SyncScope; right: SyncScope }): boolean {
  return syncScopeKey({ scope: left }) === syncScopeKey({ scope: right });
}
