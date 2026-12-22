import { TOOL_PERMISSION_REFUSAL } from "../tool-permissions.js";
/**
 * Transport-neutral plan -> confirm -> execute approval ceremony.
 * Ordering: authorize, token state, fresh actor identity, scope/hash, atomic redeem, mutation.
 * Mutation receives the verified plan and must not independently rederive its write set.
 * O(1) local work plus injected port costs; no lock or transactional rollback is implied.
 */
import { nowIso, type Clock, type IdGenerator } from "../primitives/index.js";
import { canonicalJson } from '../records.js';
import type { ApprovalActivation } from './approval-scopes.js';
import type { AuthorizeFn, InstanceAuthorizeFn, PrincipalKind } from "./ports.js";
import {
  type ConfirmationTokenRecord,
  type TokenStorePort,
  TokenAlreadyRedeemedError,
  TokenExpiredError,
  approvalExpiry,
  isRedeemable,
  mintToken,
} from "./token.js";

export interface GatedMutationHooks<TDetails, TResult> {
  domain: string;
  readPermission: string;
  mutatePermission: string;
  /** Workspace scope is the authorization target; for instance scope this is only an opaque
   * audit label. A workspace grant must never stand in for authority over every workspace. */
  scopeId: string;
  /** Omission preserves workspace authorization; instance scope uses its own injected evaluator. */
  scopeKind?: "workspace" | "instance";
  /** Digest the validated input before constructing these hooks. Supply the same binding
   * when planning, confirming and executing the selected action. */
  approvalBinding?: { readonly inputDigest: string; readonly activation?: ApprovalActivation };
  computePlan(required: Record<string, never>): Promise<{ planHash: string; details: TDetails }>;
  /**
   * Apply the verified plan, never recompute it: token redemption and any intervening mutation
   * work separate verification from application, and this gateway takes no operation lock.
   * Re-deriving there can apply a different write set from the one the operator approved.
   * A mutation without plan-dependent work can ignore this argument.
   */
  executeMutation(verified: { planHash: string; details: TDetails }): Promise<TResult>;
  /** Resolve fresh at execution: the user itself, an agent's current delegator, or an API key's
   * owning user. Confirm-time identity can become stale before redemption. */
  resolveActorClassIdentity(params: { principalId: string; principalKind: PrincipalKind }): Promise<string | null>;
}

export interface IssuedApproval {
  planId: string;
  planHash: string;
  domain: string;
  scopeId: string;
  scopeKind: "workspace" | "instance";
  issuedAt: string;
  ownerPrincipalId: string;
}

export interface IssuedApprovalStore {
  /** Pending stores require a digest of the exact validated input at every ceremony step. */
  readonly requiresInputBinding?: true;
  save(card: IssuedApproval, context?: {
    details: unknown;
    expiresAt: string;
    activation?: ApprovalActivation;
  }): Promise<void>;
  find(planId: string): Promise<IssuedApproval | null>;
  tryClaim(required: { planId: string; now: string; expiresAt: string }): Promise<boolean>;
}

export interface GatewayDeps {
  /** Required token policy: caller supplies the complete opaque token and TTL. */
  generateToken: (required: Record<string, never>) => string;
  ttlSeconds: number;
  clock: Clock;
  idGen: IdGenerator;
  authorize: AuthorizeFn;
  /** Missing instance authorization must deny, never fall back to a workspace-scoped grant. */
  authorizeInstance?: InstanceAuthorizeFn;
  tokens: TokenStorePort;
  /** Opt in to issuance-relative TTL and direct owner settlement. Use a trusted store with expiry
   * and insert-only issuance. Atomic claim must refuse missing, expired and already claimed cards. */
  issuedApprovals?: IssuedApprovalStore;
}

export interface GatewayPlan {
  domain: string;
  planId: string;
  planHash: string;
  details: unknown;
}

export class ForbiddenError extends Error {
  readonly reasonCode: string;
  readonly [TOOL_PERMISSION_REFUSAL]: string | true;

  constructor(required: { message: string; reasonCode: string; permission?: string }, optional: ErrorOptions = {}) {
    super(required.message, optional);
    this[TOOL_PERMISSION_REFUSAL] = required.permission ?? true;
    this.reasonCode = required.reasonCode;
  }
}

export class PlanStaleError extends Error {
  readonly code = "PLAN_STALE";

  constructor(required: { message: string }, optional: ErrorOptions = {}) {
    super(required.message, optional);
  }
}

// Reserved for a host that cannot establish caller identity before entering the ceremony;
// the gateway itself does not currently raise this error.
export class UnauthenticatedError extends Error {
  constructor(required: { message: string }, optional: ErrorOptions = {}) {
    super(required.message, optional);
  }
}

/**
 * Share this scope decision with route authorization before operation-lock acquisition. A route
 * that hardcodes workspace authorization can briefly acquire a lock with insufficient instance
 * authority before the deeper gate refuses it. Missing instance wiring therefore denies outright.
 */
export async function authorizeForHooks(
  required: { deps: GatewayDeps; hooks: GatedMutationHooks<unknown, unknown>; principalId: string; permission: string }
): Promise<{ allowed: boolean; reason: string }> {
  const { deps, hooks, principalId, permission } = required;
  if (hooks.scopeKind !== "instance") {
    return deps.authorize({ principalId, permission, workspaceId: hooks.scopeId });
  }
  if (!deps.authorizeInstance) {
    return { allowed: false, reason: "INSTANCE_AUTHORIZATION_NOT_CONFIGURED" };
  }
  return deps.authorizeInstance({ principalId, permission });
}

/** Fresh authorization gate shared by plan/confirm/execute; refuses with NOT_AUTHORIZED. */
async function requireAuthorization(
  required: { deps: GatewayDeps; hooks: GatedMutationHooks<unknown, unknown>; principalId: string; permission: string }
): Promise<void> {
  const { principalId, permission } = required;
  const authResult = await authorizeForHooks(required);
  if (!authResult.allowed) {
    throw new ForbiddenError({ message: `principal '${principalId}' is not authorized for '${permission}' (${authResult.reason})`, reasonCode: "NOT_AUTHORIZED", permission });
  }
}

/** The refusal for a token that cannot be redeemed: already redeemed, otherwise expired. */
function unredeemableTokenError(record: ConfirmationTokenRecord | null): Error {
  if (record?.status === "redeemed") {
    return new TokenAlreadyRedeemedError({ message: `confirmation token has already been redeemed` });
  }
  return new TokenExpiredError({ message: `confirmation token has expired` });
}

/** Look up the presented token and refuse it unless it is still minted and unexpired. */
async function loadRedeemableToken(
  required: { deps: GatewayDeps; confirmationToken: string }
): Promise<ConfirmationTokenRecord> {
  const { deps, confirmationToken } = required;
  const record = await deps.tokens.findByToken({ token: confirmationToken });
  if (!record) {
    throw new TokenExpiredError({ message: `confirmation token was not found` });
  }
  if (!isRedeemable({ record, now: nowIso({ clock: deps.clock }) })) throw unredeemableTokenError(record);
  return record;
}

function requirePendingInput(binding: GatedMutationHooks<unknown, unknown>['approvalBinding']): void {
  // A reviewed pending card must bind the validated input as well as the domain's plan.
  if (!binding?.inputDigest) {
    throw new ForbiddenError({ message: 'Pending cards require an input digest.', reasonCode: 'INPUT_BINDING_REQUIRED' });
  }
}

function boundPlanHash(deps: GatewayDeps, hooks: GatedMutationHooks<unknown, unknown>, planHash: string): string {
  const binding = hooks.approvalBinding;
  const pending = deps.issuedApprovals?.requiresInputBinding;
  if (pending) requirePendingInput(binding);
  // Legacy domains already carry their plan identity in the domain-specific hash.
  if (!binding) return planHash;
  binding.activation?.signal.throwIfAborted();
  const identity = [hooks.domain, binding.activation?.id ?? null, binding.inputDigest, planHash];
  // Pending cards bind the authorization scope kind even when two scopes share the same ID.
  return canonicalJson({ value: pending ? [...identity, hooks.scopeKind ?? 'workspace'] : identity });
}

// Planning is read-only: check read permission and derive details, never invoke executeMutation.
export async function plan(
  required: { deps: GatewayDeps; principalId: string; principalKind: PrincipalKind; hooks: GatedMutationHooks<unknown, unknown> },
  _optional: Record<string, never> = {}
): Promise<GatewayPlan> {
  const { deps, principalId, hooks } = required;

  await requireAuthorization({ deps, hooks, principalId, permission: hooks.readPermission });

  const { planHash, details } = await hooks.computePlan({});
  const planId = deps.idGen.newId();
  const boundHash = boundPlanHash(deps, hooks, planHash);
  // Stateless plans need no issuance write or asynchronous settlement.
  if (deps.issuedApprovals) {
    await saveIssuedCard(deps.issuedApprovals, required, { planId, planHash: boundHash, details });
  }
  return { domain: hooks.domain, planId, planHash: boundHash, details };
}

async function saveIssuedCard(
  store: IssuedApprovalStore,
  { deps, hooks, principalId, principalKind }: Parameters<typeof plan>[0],
  { planId, planHash, details }: Omit<GatewayPlan, 'domain'>,
): Promise<void> {
  // The card belongs to the current user/agent owner, not any other authorized principal.
  const ownerPrincipalId = await hooks.resolveActorClassIdentity({ principalId, principalKind });
  if (ownerPrincipalId === null) {
    throw new ForbiddenError({ message: "Cannot issue an approval card without an owner.", reasonCode: "OWNER_REQUIRED" });
  }
  const issuedAt = nowIso({ clock: deps.clock });
  const card = {
    planId, planHash, domain: hooks.domain, scopeId: hooks.scopeId, ownerPrincipalId,
    scopeKind: hooks.scopeKind ?? 'workspace', issuedAt,
  } as const;
  // Only pending stores need a display snapshot and activation lease.
  if (store.requiresInputBinding) {
    const activation = hooks.approvalBinding?.activation;
    await store.save(card, { details, expiresAt: approvalExpiry(issuedAt, deps.ttlSeconds), ...(activation && { activation }) });
    // Revocation can win while issuance is in flight.
    activation?.signal.throwIfAborted();
  } else {
    await store.save(card);
  }
}

async function approvalIssuance({ deps, hooks, planId, planHash, principalId }: {
  deps: GatewayDeps; hooks: GatedMutationHooks<unknown, unknown>; planId: string; planHash: string; principalId: string;
}): Promise<string> {
  const store = deps.issuedApprovals;
  if (!store) return nowIso({ clock: deps.clock });
  const card = await store.find(planId);
  // A presented ID must refer to the original server-issued card and its exact scope and hash.
  if (!card || card.planHash !== planHash || card.domain !== hooks.domain ||
    card.scopeId !== hooks.scopeId || card.scopeKind !== (hooks.scopeKind ?? "workspace")) {
    throw new PlanStaleError({ message: "Confirmation does not match an issued approval card." });
  }
  // An otherwise authorized user cannot spend another owner's card.
  if (card.ownerPrincipalId !== principalId) {
    throw new ForbiddenError({ message: "This approval card belongs to another principal.", reasonCode: "ACTOR_CLASS_MISMATCH" });
  }
  return card.issuedAt;
}

// Confirmation is a human/API-key act: an agent may redeem its delegator's approval later,
// but may never mint its own confirmation, regardless of its mutation permissions.
export async function confirm(
  required: {
    deps: GatewayDeps;
    principalId: string;
    principalKind: PrincipalKind;
    hooks: GatedMutationHooks<unknown, unknown>;
    planId: string;
    planHash: string;
    signal?: AbortSignal;
  },
  _optional: Record<string, never> = {}
): Promise<ConfirmationTokenRecord> {
  const { deps, principalId, principalKind, hooks, planId, planHash } = required;

  if (principalKind === "agent") {
    throw new ForbiddenError({ message: `agent principals may not confirm a gated mutation`, reasonCode: "AGENT_CANNOT_CONFIRM" });
  }

  await requireAuthorization({ deps, hooks, principalId, permission: hooks.mutatePermission });

  await verifyConfirmationPlan(deps, hooks, planHash);
  requireDirectConfirmer(deps, principalKind);
  const issuedAt = await approvalIssuance({ deps, hooks, planId, planHash, principalId });
  const token = mintToken({
    planId,
    planHash,
    scopeId: hooks.scopeId,
    confirmerPrincipalId: principalId,
    now: issuedAt,
    generateToken: deps.generateToken,
    ttlSeconds: deps.ttlSeconds,
  });
  required.signal?.throwIfAborted();
  // Claim preceding token persistence fails closed if saving the token fails.
  if (deps.issuedApprovals && !await deps.issuedApprovals.tryClaim({
    planId, now: nowIso({ clock: deps.clock }), expiresAt: token.expiresAt,
  })) {
    throw new TokenExpiredError({ message: "The issued card has expired or was already confirmed." });
  }
  await deps.tokens.save({ record: token });
  // Uninstall can win while the backing store is saving the token.
  hooks.approvalBinding?.activation?.signal.throwIfAborted();
  return token;
}

async function verifyConfirmationPlan(
  deps: GatewayDeps, hooks: GatedMutationHooks<unknown, unknown>, planHash: string,
): Promise<void> {
  // Legacy confirmations without an input binding defer plan verification to execute.
  if (!hooks.approvalBinding && !deps.issuedApprovals?.requiresInputBinding) return;
  const current = await hooks.computePlan({});
  // The approval must correspond to the input that produced the reviewed plan.
  if (boundPlanHash(deps, hooks, current.planHash) !== planHash) {
    throw new PlanStaleError({ message: 'The approved input or plan has changed. Re-plan and re-confirm.' });
  }
}

function requireDirectConfirmer(deps: GatewayDeps, principalKind: PrincipalKind): void {
  // Issuance mode is for a direct user, with no delegated or API-key redemption.
  if (deps.issuedApprovals && principalKind !== 'user') {
    throw new ForbiddenError({ message: 'An issued card requires direct owner confirmation.', reasonCode: 'OWNER_REQUIRED' });
  }
}

function isDirectOwnerWhenRequired({ deps, principalKind, principalId, record }: {
  deps: GatewayDeps; principalKind: PrincipalKind; principalId: string; record: ConfirmationTokenRecord;
}): boolean {
  return deps.issuedApprovals === undefined || (principalKind === "user" && principalId === record.confirmerPrincipalId);
}

/**
 * Rejection precedence is binding when failures co-occur: fresh authorization, token state,
 * fresh actor identity, then plan validity. Expired/redeemed tokens win over identity mismatch;
 * identity mismatch wins over a simultaneously stale plan. Typed errors keep these outcomes
 * distinct for callers. Only atomic redemption permits the domain mutation.
 */
export async function execute<TResult>(
  required: {
    deps: GatewayDeps;
    principalId: string;
    principalKind: PrincipalKind;
    hooks: GatedMutationHooks<unknown, TResult>;
    confirmationToken: string;
    signal?: AbortSignal;
  },
  _optional: Record<string, never> = {}
): Promise<TResult> {
  // Reevaluate authorization here; confirm-time permission is not authority to execute later.
  const { deps, principalId, principalKind, hooks, confirmationToken } = required;
  await requireAuthorization({ deps, hooks, principalId, permission: hooks.mutatePermission });
  const record = await loadRedeemableToken({ deps, confirmationToken });
  const resolvedIdentity = await hooks.resolveActorClassIdentity({ principalId, principalKind });
  if (resolvedIdentity !== record.confirmerPrincipalId || !isDirectOwnerWhenRequired({ deps, principalKind, principalId, record })) {
    throw new ForbiddenError({ message: `principal '${principalId}' (kind '${principalKind}') is not the confirmer of this token`, reasonCode: "ACTOR_CLASS_MISMATCH" });
  }

  if (record.scopeId !== hooks.scopeId) {
    throw new ForbiddenError({ message: `confirmation token belongs to a different scope`, reasonCode: "SCOPE_MISMATCH" });
  }
  // Retain these verified details through redemption so application cannot choose a new plan.
  const { planHash, details } = await hooks.computePlan({});
  if (boundPlanHash(deps, hooks, planHash) !== record.planHash) {
    throw new PlanStaleError({
      message: `the plan backing this confirmation has changed since it was confirmed; re-plan and re-confirm`
    });
  }
  // Concurrent executions can pass every earlier check; atomic redemption makes the loser fail
  // before its domain mutation, preventing a second application of the same approval.
  const now = nowIso({ clock: deps.clock });
  required.signal?.throwIfAborted();
  const { redeemed, record: latestRecord } = await deps.tokens.tryRedeem({ token: confirmationToken, now });
  if (!redeemed) throw unredeemableTokenError(latestRecord);

  // Uninstall can win while the backing store is redeeming the token.
  hooks.approvalBinding?.activation?.signal.throwIfAborted();
  return hooks.executeMutation({ planHash, details });
}
