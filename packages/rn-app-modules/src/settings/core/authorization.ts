/**
 * @file The one host authorization step shared by reads, writes, the change feed and reconnect.
 *
 * It never decides policy itself: the caller has already checked the authoritative switch, the
 * pinned policy generation and the grant epoch. Every operation asks the host afresh - there is
 * no allow-cache to outlive a revocation - and only the literal boolean `true` is an allow.
 *
 * The host also receives the app partition and the actual target member, so a decision can be
 * scoped to both instead of being inferred from the caller alone.
 */
import type { UUID } from '@jini-ai/core/primitives';
import type { SettingsEnvironment } from './contracts.js';
import { SettingsAuthorizationError } from './errors.js';

/**
 * The authorizer shape this boundary calls: Jini's own parameters plus the app partition. It is
 * structurally a Jini `AuthorizeFn`, so a host's existing authorizer satisfies it unchanged; a
 * host that wants partition-aware decisions can read the two extra optional fields.
 */
export type SettingsAuthorizeFn = (params: {
  principalId: UUID;
  permission: string;
  workspaceId: UUID;
  entityType?: string;
  entityId?: UUID;
  appId?: string;
  environment?: SettingsEnvironment;
}) => Promise<{ allowed: boolean; reason: string }>;

/** Everything one authorization decision is scoped by. */
export interface SettingsAuthorizationRequest {
  readonly epoch: number;
  /** The member the action addresses; sent to the host as the entity id. */
  readonly target: UUID;
  readonly permission: string;
  readonly principalId: UUID;
  readonly workspaceId: UUID;
  readonly appId: string;
  readonly environment: SettingsEnvironment;
  readonly authorize: SettingsAuthorizeFn;
}

/**
 * Authorizes one action with a fresh host decision.
 *
 * A deny, a missing decision, a non-boolean `allowed` or a rejection all refuse: only `=== true`
 * is an allow. The returned reason is host text and is never trusted for control flow.
 *
 * @throws {SettingsAuthorizationError} when the host does not return a literal allow.
 * @complexity O(1) plus one host authorize.
 */
export async function authorizeSettingsAction(required: SettingsAuthorizationRequest): Promise<void> {
  let decision: unknown;
  try {
    decision = await required.authorize({
      principalId: required.principalId,
      permission: required.permission,
      workspaceId: required.workspaceId,
      entityType: 'setting-value',
      entityId: required.target,
      appId: required.appId,
      environment: required.environment,
    });
  } catch (error) {
    throw new SettingsAuthorizationError(
      { permission: required.permission, reason: 'the host rejected the authorization request' },
      { cause: error },
    );
  }
  const allowed = typeof decision === 'object' && decision !== null
    && (decision as { allowed?: unknown }).allowed === true;
  if (!allowed) {
    const reason = typeof decision === 'object' && decision !== null
      && typeof (decision as { reason?: unknown }).reason === 'string'
      ? (decision as { reason: string }).reason
      : 'the host did not return an allow decision';
    throw new SettingsAuthorizationError({ permission: required.permission, reason });
  }
}
