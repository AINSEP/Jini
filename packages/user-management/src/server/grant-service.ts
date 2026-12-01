import { principalKindMayExercisePermission } from "../core/principal-kind-policy.js";
import { nowIso as kernelNowIso } from "@jini-ai/core/primitives";
import { inIdentityTransaction } from "./identity-transaction.js";
import type { UUID } from "@jini-ai/core/primitives";
import { authorize, resolveEffectivePermissions, type AuthorizeDeps } from "./authorize.js";
import type { AuthServiceDeps } from "./auth-service.js";
import type { IdentityRepos } from "@jini-ai/core/contracts/site/user-management";
import {
  GrantExceedsIssuerError,
  IdentityConflictError,
  IdentityForbiddenError,
  IdentityNotFoundError,
  IdentityValidationError,
  OwnerRequiredError,
} from "../core/errors.js";
import {
  type PolicyPermissionRecord,
  type PolicyRecord,
  type PrincipalPolicyRecord,
  type PrincipalRecord,
  type PrincipalRoleRecord,
  type RoleRecord,
  type UserRecord,
} from "@jini-ai/core/contracts/site/user-management";
import { normalizeUsername } from "./username.js";
import { validatePasswordPolicy } from "./password-policy.js";

/**
 * @file Human grant-writing transitions (state.spec.md §3): `CREATE_USER`,
 * `CREATE_ROLE`, `CREATE_POLICY`, `ASSIGN_ROLE`, `ATTACH_POLICY`.
 *
 * Purpose:
 * The only usable identity principal before this file was the seeded owner —
 * there was no API path to create a second user or grant/change permissions.
 * These five functions are that path, following `auth-service.ts`'s exact
 * shape (`{ deps: AuthServiceDeps, input: {...} }`, one exported async
 * function per transition, plain `Error` subclasses for control flow).
 *
 * Out of scope (deferred, see the dispatch directive): `ISSUE_API_KEY`,
 * `CREATE_PRINCIPAL` (api_key/agent principal creation), agent/api_key
 * delegation, `WRITE_POLICY_PERMISSION`, `DISABLE_PRINCIPAL`.
 *
 * Architectural role:
 * Ordinary core functions, not ports (mirrors `auth-service.ts`'s reasoning —
 * grant-writing logic has one implementation). Each function calls
 * `authorize`/`resolveEffectivePermissions` from `authorize.ts` itself
 * (rather than pushing the gate into the route layer, the way
 * `members/disable.ts`'s route does) so the caller-permission gate and the
 * clamp are exercised directly by unit tests, no HTTP harness needed.
 * See docs/decisions/DR-002-grant-authority-and-admin-safety.md.
 */

/**
 * Assemble the `AuthorizeDeps` bag `authorize()`/`resolveEffectivePermissions()` expect from the
 * flat `IdentityRepos` bag. Exported so `admin-crud-service.ts`'s new transitions
 * (`ENABLE_PRINCIPAL`/`UPDATE_USER`/`RESET_USER_PASSWORD`/`UPDATE_ROLE`/`UPDATE_POLICY`/
 * `DELETE_ROLE`/`DELETE_POLICY`/`WRITE_POLICY_PERMISSION`/`DISABLE_PRINCIPAL`) reuse the identical
 * gate/clamp logic rather than duplicating it — same file-split reasoning `auth-service.ts` and
 * `grant-service.ts` already use (one shared helper set, two transition files).
 */
export function authorizeDepsFrom(repos: IdentityRepos): AuthorizeDeps {
  return {
    principals: repos.principals,
    principalRoles: repos.principalRoles,
    rolePolicies: repos.rolePolicies,
    principalPolicies: repos.principalPolicies,
    policyPermissions: repos.policyPermissions,
  };
}

/** True iff `principalId` holds the owner wildcard `*` (unconstrained) in its effective set. */
export async function principalHoldsOwnerWildcard(required: {
  deps: AuthServiceDeps;
  workspaceId: UUID;
  principalId: UUID;
}, _optional: Record<string, never> = {}): Promise<boolean> {
  const { deps, workspaceId, principalId } = required;
  const effectiveRows = await resolveEffectivePermissions({
    deps: authorizeDepsFrom(deps.repos),
    principalId,
    workspaceId,
  });
  return effectiveRows.some((row) => row.permission === "*" && row.resourceType == null && row.constraintJson == null);
}

/** Owner-account writes reuse the same unconstrained wildcard test as the active-owner floor. */
export async function assertOwnerTargetMayBeModified(required: {
  deps: AuthServiceDeps;
  workspaceId: UUID;
  callerPrincipalId: UUID;
  principalId: UUID;
}): Promise<void> {
  const { deps, workspaceId, callerPrincipalId, principalId } = required;
  if (!(await principalHoldsOwnerWildcard({ deps, workspaceId, principalId }))) return;
  // Delegated management must never become authority over an owner's account or credentials.
  if (!(await principalHoldsOwnerWildcard({ deps, workspaceId, principalId: callerPrincipalId }))) {
    throw new OwnerRequiredError({ message: "only an owner can modify an owner principal" });
  }
}

/**
 * Fail-closed caller-permission gate shared by every transition in this file.
 * Throws `IdentityForbiddenError` (403 `FORBIDDEN`) unless the caller holds
 * at least one of `permissions` (an OR gate where the transition permits it;
 * operator creation requires `user.manage`, while self-profile edits retain their existing OR).
 *
 * @complexity O(p) `authorize()` calls, p = `permissions.length` (1 or 2 in
 * every caller this pass) — each itself O(resolveEffectivePermissions), see
 * that function's doc.
 * @overallScore 100
 */
export async function assertCallerHasAnyPermission(required: {
  deps: AuthServiceDeps;
  workspaceId: UUID;
  callerPrincipalId: UUID;
  permissions: readonly string[];
}): Promise<void> {
  const { deps, workspaceId, callerPrincipalId, permissions } = required;

  let lastReason = "no_grant";
  for (const permission of permissions) {
    const result = await authorize({
      deps: authorizeDepsFrom(deps.repos),
      principalId: callerPrincipalId,
      permission,
      context: { workspaceId },
    });
    if (result.allowed) return;
    lastReason = result.reason;
  }

  throw new IdentityForbiddenError({ message: `principal '${callerPrincipalId}' is not authorized for any of [${permissions.join(", ")}]`, permission: permissions.join("|"), reason: lastReason });
}

/** Runs `execute` in one identity transaction after the caller passes `assertCallerHasAnyPermission`, so the check and the write see the same snapshot. */
export function inAuthorizedIdentityTransaction<T>(
  { deps, workspaceId, callerPrincipalId, permissions, execute }: { deps: AuthServiceDeps; workspaceId: UUID; callerPrincipalId: UUID; permissions: readonly string[]; execute: () => Promise<T> },
  _optional: Record<string, never> = {},
): Promise<T> {
  return inIdentityTransaction({ transactions: deps.repos.transactions, workspaceId, execute: async () => {
    await assertCallerHasAnyPermission({ deps, workspaceId, callerPrincipalId, permissions });
    return execute();
  } });
}

/** True iff `effectiveRows` contains an unconstrained hold of `permission` — an exact match with
 * `resourceType`/`constraintJson` both null, or the owner wildcard `*` (which counts as an
 * unconstrained hold of every permission).
 * See docs/decisions/DR-002-grant-authority-and-admin-safety.md.
 */
function holdsUnconstrained(effectiveRows: readonly PolicyPermissionRecord[], permission: string): boolean {
  const hasWildcard = effectiveRows.some(
    (row) => row.permission === "*" && row.resourceType == null && row.constraintJson == null
  );
  if (hasWildcard) return true;
  return effectiveRows.some(
    (row) => row.permission === permission && row.resourceType == null && row.constraintJson == null
  );
}

/**
 * The grant-authority clamp (feature.spec.md, state.spec §3
 * `ASSIGN_ROLE`/`ATTACH_POLICY` rows): every permission in `conferredPermissions`
 * must be a matching effective row the caller holds unconstrained
 * (`resourceType`/`constraintJson` both null; owner's `*` qualifies for all).
 * A permission held only conditionally (resource-scoped or constraint-bound)
 * cannot be delegated. Throws `GrantExceedsIssuerError` (403
 * `GRANT_EXCEEDS_ISSUER`) naming every offending permission, and writes no
 * grant row (caller does the write only after this resolves).
 *
 * @complexity O(resolveEffectivePermissions) + O(k) local filtering, k =
 * `conferredPermissions.length` (bounded by one role's/policy's permission
 * rows — a handful, per `identity/INFO.md`'s scale assumptions).
 * @overallScore 100
 * See docs/decisions/DR-002-grant-authority-and-admin-safety.md.
 */
export async function assertGrantClamp(required: {
  deps: AuthServiceDeps;
  workspaceId: UUID;
  callerPrincipalId: UUID;
  conferredPermissions: readonly string[];
}): Promise<void> {
  const { deps, workspaceId, callerPrincipalId, conferredPermissions } = required;
  const distinctPermissions = [...new Set(conferredPermissions)];
  if (distinctPermissions.length === 0) return;

  const effectiveRows = await resolveEffectivePermissions({
    deps: authorizeDepsFrom(deps.repos),
    principalId: callerPrincipalId,
    workspaceId,
  });

  const offendingPermissions = distinctPermissions.filter(
    (permission) => !holdsUnconstrained(effectiveRows, permission)
  );
  if (offendingPermissions.length > 0) {
    throw new GrantExceedsIssuerError({ message: `principal '${callerPrincipalId}' cannot grant permission(s) it does not hold unconstrained: ${offendingPermissions.join(", ")}`, offendingPermissions: offendingPermissions });
  }
}

/**
 * `ASSIGN_ROLE`/`ATTACH_POLICY`'s shared human-target-only rule :
 * machine (`api_key`/`system`) principal authority is set solely at
 * issuance, never mutated by a later human-grant transition. Throws
 * `IdentityValidationError` (400 `VALIDATION_ERROR`) for a non-`user` target;
 * a missing target throws `IdentityNotFoundError`. This check runs *before* the clamp ( note:
 * "does not reach this clamp").
 * See docs/decisions/DR-002-grant-authority-and-admin-safety.md.
 */
async function findAssignableTargetOrThrow(required: {
  deps: AuthServiceDeps;
  workspaceId: UUID;
  principalId: UUID;
  transitionName: "ASSIGN_ROLE" | "ATTACH_POLICY";
}): Promise<PrincipalRecord> {
  const { deps, workspaceId, principalId, transitionName } = required;
  const target = await deps.repos.principals.findById({ workspaceId, id: principalId });
  if (!target) {
    throw new IdentityNotFoundError({ message: `principal '${principalId}' was not found` });
  }
  if (target.kind !== "user") {
    throw new IdentityValidationError({ message: `${transitionName} target must be a human (kind='user') principal, got kind='${target.kind}'` });
  }
  return target;
}

/**
 * `CREATE_USER` (state.spec §3). Atomically mints a NEW
 * `kind='user'` principal and its `users` row — the `principalId` is always
 * generated here, never caller-supplied, so this transition can never attach
 * a credential to a pre-existing principal (the privilege-escalation
 * class: an earlier draft let an admin bind a password to the seeded owner
 * principal and log in as owner). Gated by `user.manage`; front-end
 * `member.manage` never authorizes minting an operator credential.
 *
 * "Atomically" here means structurally, not via a DB transaction — the
 * in-memory adapters have no cross-repo transaction (same disclosed gap as
 * `seed.ts`/`executeCommand`'s compensating-rollback path). The invariant
 * that actually matters (no credential ever attaches to an existing
 * principal) holds regardless, because `principalId` is generated inline and
 * the password is hashed before either row is written, so a hashing failure
 * leaves no orphan principal. A future SQLite adapter wraps both writes in
 * one real transaction (port/adapter rule-of-two) without changing this contract.
 *
 * @complexity O(1) — one permission check, one username lookup, one hash,
 * two saves.
 * @overallScore 100
 * See docs/decisions/DR-002-grant-authority-and-admin-safety.md.
 */
export async function createUser(required: {
  deps: AuthServiceDeps;
  input: { workspaceId: UUID; callerPrincipalId: UUID; username: string; password: string };
}, optional: { email?: string | undefined; signal?: AbortSignal | undefined } = {}): Promise<{ principal: PrincipalRecord; user: UserRecord }> {
  const { deps } = required;
  const { signal, ...rest } = optional;
  const input = { ...required.input, ...rest };

  await assertCallerHasAnyPermission({
    deps,
    workspaceId: input.workspaceId,
    callerPrincipalId: input.callerPrincipalId,
    // Member administration must not mint principals that can log into the operator plane.
    permissions: ["user.manage"],
  });

  const username = normalizeUsername({ raw: input.username ?? "" });
  if (!username || !input.password) {
    throw new IdentityValidationError({ message: "username and password are required" });
  }
  // Presence-and-upper-bound-only policy (MSG-04, no minimum length) — never reaches seed.ts's
  // owner password, see password-policy.ts's own header for why that separation is deliberate.
  const passwordError = validatePasswordPolicy({ password: input.password });
  if (passwordError) {
    throw new IdentityValidationError({ message: passwordError });
  }

  const existingUser = await deps.repos.users.findByUsername({ workspaceId: input.workspaceId, username });
  if (existingUser) {
    throw new IdentityConflictError({ message: `username '${username}' is already in use` });
  }

  const passwordHash = await deps.hasher.hash({ password: input.password });
  // Hashing is the slow step; a caller cancelled meanwhile must not get a new principal.
  signal?.throwIfAborted();
  const nowIso = kernelNowIso({ clock: deps.clock });
  const principalId = deps.idGen.newId();

  const principal: PrincipalRecord = {
    id: principalId,
    workspaceId: input.workspaceId,
    kind: "user",
    displayName: username,
    status: "active",
    createdAt: nowIso,
  };
  const user: UserRecord = { version: 1,
    principalId,
    workspaceId: input.workspaceId,
    username,
    email: input.email,
    passwordHash,
  };

  await deps.repos.principals.save(principal);
  await deps.repos.users.save(user);

  return { principal, user };
}

/**
 * `CREATE_ROLE` (state.spec §3). Gated by `role.manage`. Always mints
 * `isBuiltin=false` — built-ins are SEED-only and immutable.
 *
 * Deviation from the state.spec §3 table (disclosed): that row lists
 * `name`, `description?` jointly for `CREATE_ROLE`/`CREATE_POLICY`, but
 * `RoleRecord` (types.ts, frozen before this task) has no `description`
 * field — only `PolicyRecord` does. `createRole` therefore takes `name`
 * only; `createPolicy` below takes both.
 *
 * @complexity O(1) — one permission check, one save.
 * @overallScore 100
 * See docs/decisions/DR-002-grant-authority-and-admin-safety.md.
 */
export async function createRole(required: {
  deps: AuthServiceDeps;
  input: { workspaceId: UUID; callerPrincipalId: UUID; name: string };
}): Promise<{ role: RoleRecord }> {
  const { deps, input } = required;

  await assertCallerHasAnyPermission({
    deps,
    workspaceId: input.workspaceId,
    callerPrincipalId: input.callerPrincipalId,
    permissions: ["role.manage"],
  });

  const name = (input.name ?? "").trim();
  if (!name) {
    throw new IdentityValidationError({ message: "role name is required" });
  }

  const role: RoleRecord = { version: 1,
    id: deps.idGen.newId(),
    workspaceId: input.workspaceId,
    name,
    isBuiltin: false,
  };
  await deps.repos.roles.save(role);
  return { role };
}

/**
 * `CREATE_POLICY` (state.spec §3). Gated by `role.manage`. Always mints
 * `isBuiltin=false` and `isFrozen=false` — only the (out-of-scope this pass)
 * `ISSUE_API_KEY` transition ever mints `isFrozen=true` policies.
 *
 * @complexity O(1) — one permission check, one save.
 * @overallScore 100
 */
export async function createPolicy(required: {
  deps: AuthServiceDeps;
  input: { workspaceId: UUID; callerPrincipalId: UUID; name: string; };
}, optional: { description?: string | undefined } = {}): Promise<{ policy: PolicyRecord }> {
  const { deps } = required;
  const input = { ...required.input, ...optional };

  await assertCallerHasAnyPermission({
    deps,
    workspaceId: input.workspaceId,
    callerPrincipalId: input.callerPrincipalId,
    permissions: ["role.manage"],
  });

  const name = (input.name ?? "").trim();
  if (!name) {
    throw new IdentityValidationError({ message: "policy name is required" });
  }

  const policy: PolicyRecord = { version: 1,
    id: deps.idGen.newId(),
    workspaceId: input.workspaceId,
    name,
    description: input.description,
    isBuiltin: false,
    isFrozen: false,
  };
  await deps.repos.policies.save(policy);
  return { policy };
}

/**
 * `ASSIGN_ROLE` (state.spec §3). Gated by `role.manage`;
 * target must be a `kind='user'` principal; the clamp must
 * pass over every permission carried by the role's policies — so
 * assigning the built-in `owner` role requires the caller to already hold
 * the wildcard `*` (owner-only). No row is written on any rejection.
 *
 * @complexity O(resolveEffectivePermissions) + O(role's rolePolicy count)
 * round trips to gather conferred permissions — both bounded by the small,
 * hand-authored grant graph this system assumes (see `identity/INFO.md`).
 * @overallScore 100
 * See docs/decisions/DR-002-grant-authority-and-admin-safety.md.
 */
export async function assignRole(required: {
  deps: AuthServiceDeps;
  input: { workspaceId: UUID; callerPrincipalId: UUID; principalId: UUID; roleId: UUID };
}): Promise<{ assignment: PrincipalRoleRecord }> {
  const { deps, input } = required;

  return inAuthorizedIdentityTransaction({
    deps,
    workspaceId: input.workspaceId,
    callerPrincipalId: input.callerPrincipalId,
    permissions: ["role.manage"],
    execute: async () => {
      await findAssignableTargetOrThrow({
        deps,
        workspaceId: input.workspaceId,
        principalId: input.principalId,
        transitionName: "ASSIGN_ROLE",
      });

      await assertOwnerTargetMayBeModified({
        deps,
        workspaceId: input.workspaceId,
        callerPrincipalId: input.callerPrincipalId,
        principalId: input.principalId,
      });

      const role = await deps.repos.roles.findById({ workspaceId: input.workspaceId, id: input.roleId });
      if (!role) {
        throw new IdentityNotFoundError({ message: `role '${input.roleId}' was not found` });
      }

      const conferredPermissions = await rolePermissionsForAssignment({ deps, input });

      await assertGrantClamp({
        deps,
        workspaceId: input.workspaceId,
        callerPrincipalId: input.callerPrincipalId,
        conferredPermissions,
      });

      const assignment: PrincipalRoleRecord = {
        id: deps.idGen.newId(),
        workspaceId: input.workspaceId,
        principalId: input.principalId,
        roleId: input.roleId,
      };
      await deps.repos.principalRoles.save(assignment);
      return { assignment };
    },
  });
}

async function rolePermissionsForAssignment({ deps, input }: Parameters<typeof assignRole>[0]): Promise<string[]> {
  const rolePolicyLinks = await deps.repos.rolePolicies.listByRoleId({
    workspaceId: input.workspaceId,
    roleId: input.roleId,
  });
  const policyPermissionGroups = await Promise.all(
    rolePolicyLinks.map((link) =>
      deps.repos.policyPermissions.listByPolicyId({ workspaceId: input.workspaceId, policyId: link.policyId })
    )
  );
  return policyPermissionGroups.flat().map((row) => row.permission);
}

/**
 * `ATTACH_POLICY` (state.spec §3). Gated by
 * `role.manage`; target must be a `kind='user'` principal; the
 * clamp must pass over every permission the policy carries —
 * attaching the built-in `owner` policy requires the caller to already hold
 * `*` (owner-only). No row is written on any rejection.
 *
 * @complexity O(resolveEffectivePermissions) + O(policy's permission row
 * count) — both bounded, see `assignRole`'s doc.
 * @overallScore 100
 * See docs/decisions/DR-002-grant-authority-and-admin-safety.md.
 */
export async function attachPolicy(required: {
  deps: AuthServiceDeps;
  input: { workspaceId: UUID; callerPrincipalId: UUID; principalId: UUID; policyId: UUID };
}): Promise<{ attachment: PrincipalPolicyRecord }> {
  const { deps, input } = required;

  return inAuthorizedIdentityTransaction({
    deps,
    workspaceId: input.workspaceId,
    callerPrincipalId: input.callerPrincipalId,
    permissions: ["role.manage"],
    execute: async () => {
      await findAssignableTargetOrThrow({
        deps,
        workspaceId: input.workspaceId,
        principalId: input.principalId,
        transitionName: "ATTACH_POLICY",
      });

      await assertOwnerTargetMayBeModified({
        deps,
        workspaceId: input.workspaceId,
        callerPrincipalId: input.callerPrincipalId,
        principalId: input.principalId,
      });

      const policy = await deps.repos.policies.findById({ workspaceId: input.workspaceId, id: input.policyId });
      if (!policy) {
        throw new IdentityNotFoundError({ message: `policy '${input.policyId}' was not found` });
      }

      const permissionRows = await deps.repos.policyPermissions.listByPolicyId({
        workspaceId: input.workspaceId,
        policyId: input.policyId,
      });
      const conferredPermissions = permissionRows.map((row) => row.permission);

      await assertGrantClamp({
        deps,
        workspaceId: input.workspaceId,
        callerPrincipalId: input.callerPrincipalId,
        conferredPermissions,
      });

      const attachment: PrincipalPolicyRecord = {
        id: deps.idGen.newId(),
        workspaceId: input.workspaceId,
        principalId: input.principalId,
        policyId: input.policyId,
      };
      await deps.repos.principalPolicies.save(attachment);
      return { attachment };
    },
  });
}

/**
 * Count `active` principals in `workspaceId` that hold the owner wildcard `*` ( own
 * definition of "owner-`*` principal"). O(n) in the workspace's principal count, n bounded by the
 * same operator-managed-roster assumption `identity/INFO.md` documents.
 * See docs/decisions/DR-002-grant-authority-and-admin-safety.md.
 */
export async function countActiveOwnerWildcardPrincipals(required: {
  deps: AuthServiceDeps;
  workspaceId: UUID;
}): Promise<number> {
  const { deps, workspaceId } = required;
  const principals = await deps.repos.principals.list({ workspaceId });
  // A kind barred from operator permissions (a site `member`) can never act as an owner, so it is
  // not counted even if a `*` row reaches it — and members never cost a grant read here.
  const activePrincipals = principals.filter(
    (principal) =>
      principal.status === "active" && principalKindMayExercisePermission({ kind: principal.kind })
  );
  const flags = await Promise.all(
    activePrincipals.map((principal) =>
      principalHoldsOwnerWildcard({ deps, workspaceId, principalId: principal.id })
    )
  );
  return flags.filter(Boolean).length;
}
