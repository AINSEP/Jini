import { nowIso as clockNowIso } from "@jini-ai/core/primitives";
import type { MemberSignInInput, MemberSignInResult, MembersWriteServiceDeps } from "./ports.js";
import { MemberAuthError, MemberConflictError, MemberValidationError, type MagicLinkTokenRecord, type MemberRecord } from "./types.js";
import { issueMemberSession, memberPasswordHasher } from "./member-credentials.js";
import { IdentityForbiddenError } from "../core/errors.js";
import { authorize, type AuthorizeDeps } from "../server/authorize.js";
import { validatePasswordPolicy } from "../server/password-policy.js";
import { consumeMemberChallenge, INVALID_SIGN_IN_CREDENTIAL } from "./member-challenge.js";
import { assertValidEmail } from "./member-validation.js";

/**
 * Resolves or creates a pending member for operator creation or a consumed email challenge.
 * Public sign-in requests never call this owner: unverified addresses must not create accounts.
 * Returns null for a disabled/trashed address. Principal creation precedes the member save.
 * @complexity O(1) — one lookup and at most two saves.
 */
async function resolveOrCreateSignInMember(required: {
  deps: MembersWriteServiceDeps;
  workspaceId: string;
  email: string;
  nowIso: string;
}, optional: { name?: string | undefined; memberId?: string | undefined; creationSource?: "operator" | "verified_signup"; deferCreatedNotification?: boolean | undefined } = {}): Promise<{ member: MemberRecord | null; isNewMember: boolean }> {
  const { deps, workspaceId, email, nowIso } = required;
  const existing = await deps.members.findByEmail({ workspaceId, email });
  if (existing) {
    return { member: existing.status === "disabled" || existing.status === "trash" ? null : existing, isNewMember: false };
  }

  const member: MemberRecord = {
    id: optional.memberId ?? deps.ids.newId(),
    workspaceId,
    email,
    status: "pending",
    ...(optional.name !== undefined ? { name: optional.name } : {}),
    createdAt: nowIso,
    updatedAt: nowIso,
    version: 1,
  };
  // The member's principal row comes first, so a member row never exists without one. Its kind is
  // what makes `authorize()` deny every operator permission to this member (F3144); a principal
  // left behind by a failed member save is inert for the same reason. The display name is not the
  // email, so no second copy of the address lives outside the members tables.
  await deps.principals.save({
    id: member.id,
    workspaceId,
    kind: "member",
    displayName: "Site member",
    status: "active",
    createdAt: nowIso,
  });
  await deps.members.save(member);
  if (!optional.deferCreatedNotification) notifyMemberCreated({ deps, member, creationSource: optional.creationSource ?? "operator", initialState: "pending" });
  return { member, isNewMember: true };
}

type MemberCreationInput = { workspaceId: string; email: string };
type OwnerProvisioning = { callerPrincipalId: string; repos: AuthorizeDeps; password: string };
type MemberCreationOptions = {
  name?: string | undefined;
  deferCreatedNotification?: boolean | undefined;
  /** Server-only, with the authenticated caller and the host's authorization repos. */
  ownerProvisioning?: OwnerProvisioning;
};

async function assertCanProvisionMember({ owner, workspaceId }: { owner: OwnerProvisioning; workspaceId: string }): Promise<void> {
  // Match the admin create-user permission, not the general member management grant.
  const permission = "user.manage";
  const decision = await authorize({ deps: owner.repos, principalId: owner.callerPrincipalId, permission, context: { workspaceId } });
  if (!decision.allowed) {
    throw new IdentityForbiddenError({ message: "You need permission to manage users to create a member with a password.", permission, reason: decision.reason });
  }
}

async function createPendingMember({ deps, input }: { deps: MembersWriteServiceDeps; input: MemberCreationInput },
  options: Pick<MemberCreationOptions, "name" | "deferCreatedNotification">,
): Promise<MemberRecord> {
  const { workspaceId, email } = input;
  const existing = await deps.members.findByEmail({ workspaceId, email });
  if (existing?.status === "trash") {
    throw new MemberConflictError(`member with email '${email}' is in Trash; restore it from the admin Trash screen`);
  }
  if (existing) {
    throw new MemberConflictError(`member with email '${email}' already exists`);
  }
  const { member, isNewMember } = await resolveOrCreateSignInMember(
    { deps, workspaceId, email, nowIso: clockNowIso({ clock: deps.clock }) }, options,
  );
  if (!member || !isNewMember) throw new MemberConflictError(`member with email '${email}' already exists`);
  return member;
}

async function provisionActiveMember({ deps, input, owner, options }: {
  deps: MembersWriteServiceDeps; input: MemberCreationInput; owner: OwnerProvisioning; options: MemberCreationOptions;
}): Promise<MemberRecord> {
  const lifecycle = deps.credentialLifecycle;
  if (!lifecycle) throw new MemberValidationError("Member credential transactions are unavailable.");
  if (typeof owner.password !== "string") throw new MemberValidationError("Enter a password.");
  const policyError = validatePasswordPolicy({ password: owner.password });
  if (policyError) throw new MemberValidationError(policyError);
  const passwordHash = await memberPasswordHasher({ deps }).hash({ password: owner.password });

  const member = await lifecycle.transaction(async () => {
    // Permission may have been revoked while the password was being hashed.
    await assertCanProvisionMember({ owner, workspaceId: input.workspaceId });
    const pending = await createPendingMember({ deps, input }, { name: options.name, deferCreatedNotification: true });
    await deps.members.setPasswordHash({ workspaceId: input.workspaceId, memberId: pending.id, passwordHash });
    // This path skips inbox proof. It does not claim that the email is verified.
    const active: MemberRecord = { ...pending, status: "active", version: pending.version + 1 };
    await deps.members.save(active);
    return active;
  });
  if (!options.deferCreatedNotification) notifyMemberCreated({ deps, member, creationSource: "operator", initialState: "active" });
  return member;
}

/**
 * Create a pending member by default. Trusted server callers can supply ownerProvisioning
 * to create an active member with an owner-set password under the admin user permission.
 * Neither path sends mail or mints a session. The owner path does not verify the email.
 * @complexity O(1) member writes and lookups, plus password hashing and authorization for owner provisioning.
 */
export async function createMember(required: {
  deps: MembersWriteServiceDeps;
  input: MemberCreationInput;
}, optional: MemberCreationOptions = {}): Promise<{ member: MemberRecord }> {
  const { deps, input } = required;
  const owner = optional.ownerProvisioning;
  if (owner) await assertCanProvisionMember({ owner, workspaceId: input.workspaceId });
  const email = assertValidEmail({ email: input.email });
  const name = optional.name?.trim();
  if (name !== undefined && !name) throw new MemberValidationError("name must not be blank when provided");
  const normalized = { workspaceId: input.workspaceId, email };
  const options = { name, deferCreatedNotification: optional.deferCreatedNotification };
  const member = owner
    ? await provisionActiveMember({ deps, input: normalized, owner, options })
    : await createPendingMember({ deps, input: normalized }, options);
  return { member };
}

/**
 * Resolves legacy member-bound links or creates the account for a consumed new-address link.
 * Rechecking email handles two outstanding signup links and accounts created since issuance.
 * @throws MemberAuthError for an ineligible address or a lost legacy member.
 * @complexity O(1), one lookup and at most two saves through the existing creation owner.
 */
async function resolveConsumedSignInMember(required: {
  deps: MembersWriteServiceDeps; tokenRecord: MagicLinkTokenRecord; nowIso: string;
}, _options: Record<string, never> = {}): Promise<{ member: MemberRecord; isNewMember: boolean }> {
  const { deps, tokenRecord, nowIso } = required;
  if (tokenRecord.email !== undefined) {
    const resolved = await resolveOrCreateSignInMember({
      deps, workspaceId: tokenRecord.workspaceId, email: tokenRecord.email, nowIso,
    }, { memberId: tokenRecord.memberId, creationSource: "verified_signup" });
    if (!resolved.member) throw new MemberAuthError(INVALID_SIGN_IN_CREDENTIAL);
    return { member: resolved.member, isNewMember: resolved.isNewMember };
  }
  const member = await deps.members.findById({ workspaceId: tokenRecord.workspaceId, id: tokenRecord.memberId });
  if (!member) throw new MemberAuthError(INVALID_SIGN_IN_CREDENTIAL);
  return { member, isNewMember: false };
}

/**
 * Consume a link or code: create/resolve the member, verify email, promote to active,
 * and mint a member session. The raw bearer is returned only for setting the member cookie.
 *
 * @complexity O(1) — one token lookup/consume, one member read/write, one session write.
 * @overallScore 100
 */
export async function completeSignIn(required: {
  deps: MembersWriteServiceDeps;
  input: MemberSignInInput;
}, _options: Record<string, never> = {}): Promise<MemberSignInResult> {
  const { deps, input } = required;
  const nowIso = clockNowIso({ clock: deps.clock });
  const tokenRecord = await consumeMemberChallenge({ deps, input, purpose: "signin", nowIso });

  const { member: existingMember, isNewMember } = await resolveConsumedSignInMember({ deps, tokenRecord, nowIso });
  if (existingMember.status === "disabled" || existingMember.status === "trash") {
    throw new MemberAuthError(INVALID_SIGN_IN_CREDENTIAL);
  }
  // A link minted before Trash/restore (including a request racing credential revocation) must
  // not sign the restored account back in. Profile edits and other sign-ins keep links valid.
  if (existingMember.credentialsRevokedAt && existingMember.credentialsRevokedAt >= tokenRecord.createdAt) {
    throw new MemberAuthError(INVALID_SIGN_IN_CREDENTIAL);
  }

  const member: MemberRecord = {
    ...existingMember,
    status: existingMember.status === "pending" ? "active" : existingMember.status,
    emailVerifiedAt: existingMember.emailVerifiedAt ?? nowIso,
    updatedAt: nowIso,
    version: existingMember.version + 1,
  };
  await deps.members.save(member);

  return { ...await issueMemberSession({ deps, member, nowIso }, { userAgent: input.userAgent, ip: input.ip }), isNewMember };
}

/** Notify only an actually written member. Observers cannot change durable identity or auth outcomes.
 * @complexity O(1). */
export function notifyMemberCreated(
  { deps, member, creationSource, initialState }: { deps: MembersWriteServiceDeps; member: MemberRecord;
    creationSource: "operator" | "verified_signup" | "oidc_signup"; initialState: "pending" | "active" },
  _optional: Record<string, never> = {},
): void {
  /* Optional product analytics cannot alter a committed member. */
  deps.orFallbackSync({ work: () => { deps.onMemberCreated?.({ workspaceId: member.workspaceId, memberId: member.id, creationSource, initialState }); }, fallback: undefined, step: "members.on-member-created" });
}
