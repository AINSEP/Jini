import type { AgentToolDefinition as KernelAgentToolDefinition } from "@jini-ai/core";

const USER_MANAGE = "user.manage";
const ROLE_MANAGE = "role.manage";
const MUTATES_DURABLE_STATE = "mutates-durable-state";
const CLOSED_OBJECT_SCHEMA = { type: "object", additionalProperties: false } as const;
const EXAMPLE_PRINCIPAL_ID = "example-user";
const EXAMPLE_ROLE_ID = "example-editor-role";
const EXAMPLE_POLICY_ID = "example-editor-policy";

/**
 * @file The identity (users/roles) agent-tool catalog — this domain's instance of the
 * per-domain `agent-tools.ts` convention already used by `features/content-types`,
 * `features/database`, and `features/recovery`.
 *
 * Purpose:
 * A static, in-process catalog describing every agent-callable identity tool and the permission
 * each one carries. `assistant/tool-registrations.ts` maps these entries onto handlers that call
 * `grant-service.ts` / `admin-crud-service.ts` — the SAME functions the human admin routes under
 * `server/routes/admin/users/` call. There is deliberately no path from a tool to the database
 * that skips those functions, because they are where the domain's authorization gates live.
 *
 * WHAT THIS CATALOG DELIBERATELY OMITS, and why (identity is the escalation-dense
 * surface, so the omissions are part of the design rather than a backlog):
 *
 * - `resetUserPassword`. The one identity transition that sets a credential on
 * an account the caller does not own, and — unlike `ASSIGN_ROLE`/`ATTACH_POLICY` — it carries
 * NO grant-authority clamp. A `user.manage` holder may reset the OWNER's password and
 * then authenticate as owner, so it is a full account-takeover primitive rather than a
 * permission grant. An assistant is reachable by prompt injection through ordinary operator
 * content (a form submission, a comment) in a way a human clicking the admin button is not.
 * Left human-UI-only, mirroring `packages/cms/src/content-types/agent-tools.ts`'s reasoning for never
 * exposing the destructive-cleanup confirm step to an agent.
 * - `writePolicyPermission`. This is the one policy transition still
 * deliberately excluded, and on different grounds than the five wired below: unlike
 * `identity_role_assign`/`identity_policy_attach`, which each confer whatever a role/policy
 * ALREADY carries onto exactly one named target principal, `writePolicyPermission` MUTATES a
 * shared, reusable `PolicyRecord` in place — and any non-built-in, non-frozen policy can
 * already be attached to an arbitrary number of OTHER users via `identity_policy_attach` (or to
 * roles via the seed-only `role_policies` table) before this call happens. The clamp
 * (`assertGrantClamp`) still bounds WHAT the caller can add — only a permission it itself holds
 * unconstrained — but it says nothing about WHO ends up holding it: every principal already
 * attached to that policy inherits the new permission the instant it is written, invisibly to
 * whoever asked for the one change. That is a materially different blast-radius shape than the
 * single-target primitives this catalog does wire (see the tool descriptions below), and exactly
 * the "grant that ripples to principals never named in the call" class this pass's directive
 * asks to be excluded and explained rather than wired reflexively. Left human-UI-only, where
 * the operator Roles screen's "Add permission" control still lives.
 *
 * Every OTHER policy transition (`identity_policy_list`, `identity_policy_create`,
 * `identity_policy_update`, `identity_policy_delete`, `identity_policy_attach`) IS wired below,
 * mirroring the risk profile this catalog already accepted for the equivalent role transitions
 * (`identity_role_list`/`identity_role_create`/`identity_role_rename`/`identity_role_delete`/
 * `identity_role_assign`) — see each entry's own description for why its shape matches its role
 * counterpart exactly.
 *
 * - Role REVOCATION. Not a choice: no such operation exists anywhere in this codebase.
 * `PrincipalRoleRepoPort` (`ports.ts`) declares `listByPrincipalId`, `save`, and `listByRoleId`
 * — there is no `delete`, and no service function unassigns a role. A tool cannot be written
 * against an operation the domain does not have, and adding a repo-level delete here to
 * manufacture one would be exactly the "skip the service layer" failure this work exists to
 * close. The same is true of "detach a policy from a principal" — `PrincipalPolicyRepoPort`
 * has no delete either, so `identity_policy_attach` is one-directional exactly like
 * `identity_role_assign`.
 *
 * Architectural role:
 * `user-management` library declaration only. Performs no I/O and no enforcement — `authorize` and each
 * service function's own caller-permission gate enforce at call time. The kernel supplies the
 * structural catalog contract; this domain only requires inputSchema for every wired tool,
 * so a low-level library never acquires a dependency on a host feature module.
 * See docs/decisions/DR-002-grant-authority-and-admin-safety.md.
 *
 * The permission the tool's underlying service function gates on.
 *
 * `orPermission` is present where the service accepts an OR: listing users, and updating one's
 * own email (other operator targets require `user.manage`). Recording only the first would make this catalog quietly
 * disagree with the code it describes; `__tests__/agent-tools.authorization.test.ts` derives its
 * expected permission set from BOTH fields, so an undeclared OR fails the suite.
 *
 * JSON Schema for this tool's `input`, published to the model via `ToolDescriptor.inputSchema`
 * AND interpreted as the enforcing boundary parser by `agent-tool-input.ts`.
 *
 * Required even though the kernel permits omission: every entry here is
 * wired, so there is no unwired entry whose input shape is undesigned.
 */
export type IdentityAgentToolDefinition = KernelAgentToolDefinition & { inputSchema: Readonly<Record<string, unknown>> };

/** A workspace-scoped principal id, as returned by `identity_user_list` or `identity_user_create`. */
const PRINCIPAL_ID_SCHEMA = {
  type: "string",
  minLength: 1,
  description: "The user's principalId. Get it from identity_user_list, or from identity_user_create's result.",
} as const;

/** A workspace-scoped role id, as returned by `identity_role_list` or `identity_role_create`. */
const ROLE_ID_SCHEMA = {
  type: "string",
  minLength: 1,
  description: "The role's id. Get it from identity_role_list, or from identity_role_create's result.",
} as const;

/** A workspace-scoped policy id, as returned by `identity_policy_list` or `identity_policy_create`. */
const POLICY_ID_SCHEMA = {
  type: "string",
  minLength: 1,
  description: "The policy's id. Get it from identity_policy_list, or from identity_policy_create's result.",
} as const;

/**
 * The editor basis an identity edit tool requires: the `version` its read tool returned. A server
 * read made after the model opened the record is not the model's basis — saving against it would
 * silently overwrite whatever another editor saved in between, so the tool takes the basis it read.
 */
function editorBasisSchema({ readTool, noun }: { readTool: string; noun: string }, _optional: Record<string, never> = {}) {
  return {
    type: "integer",
    minimum: 0,
    description: `The 'version' ${readTool} returned for this ${noun}. A save is refused if the ${noun} changed since that read — read it again and retry.`,
  } as const;
}

/** A required, non-blank human-authored name. `minLength` is published because the service
 * functions reject a blank/whitespace-only name — leaving it unstated would show the model a
 * contract wider than the one enforced. */
const REQUIRED_NAME_SCHEMA = {
  type: "string",
  minLength: 1,
  description: "Human-readable name. Must not be blank or whitespace-only.",
} as const;

/** The input shape of the three read tools — they take no arguments at all. */
const NO_INPUT_SCHEMA = {
  ...CLOSED_OBJECT_SCHEMA,
  required: [],
  properties: {},
} as const;

/** `{principalId}` — shared by the two principal-status transitions, which take exactly that. */
const PRINCIPAL_ONLY_INPUT_SCHEMA = {
  ...CLOSED_OBJECT_SCHEMA,
  required: ["principalId"],
  properties: { principalId: PRINCIPAL_ID_SCHEMA },
} as const;

/**
 * The identity domain's fixed agent-tool catalog.
 *
 * Ordered read-tools-first because that is the order a correct multi-step call chain uses: a model
 * cannot assign a role without a `roleId`, and the only way to learn one for an EXISTING role
 * (including the four seeded built-ins) is `identity_role_list`.
 */
export const identityAgentToolCatalog: IdentityAgentToolDefinition[] = [
  {
    name: "identity_user_list",
    purpose: "List the workspace's human operator users with their IDs, versions, statuses, and roles.",
    description: `Lists the workspace's human operator users with their principalId, version, username, email, status, and assigned roleIds.
Use when: You need to see who has operator access, check a user's status or roles, or look up a user's principalId and current version before editing, disabling, enabling, or granting access.
Don't use when: You want to list roles (use identity_role_list instead), list policies (use identity_policy_list instead), create a user (use identity_user_create instead), or reset a user's password.
Arguments: Takes no arguments (empty object {}).
Returns: { users: [{ principalId, version, username, status, roleIds, email? }] }, plus truncated: true and totalCount when more than 200 human users exist. Use principalId to target follow-up user tools and pass version as expectedVersion to identity_user_update_email or identity_user_change_username.
Side effects: None; read-only. Never returns password hashes or non-human principals.
Fails when: Input validation fails (extra properties rejected), or the caller holds neither user.manage nor member.manage (IdentityForbiddenError).
Keywords: list users, operator accounts, team members. Example requests: "show me all admin users", "who has access to this workspace?"
There is no password-reset tool. The owner resets a user's password from the Users screen in the admin (Reset password).`,
    sideEffects: "none",
    authorization: { permission: USER_MANAGE, orPermission: "member.manage" },
    inputSchema: NO_INPUT_SCHEMA,
  },
  {
    name: "identity_role_list",
    purpose: "List the workspace's built-in and custom roles with their IDs and versions.",
    description: `Lists all roles in the workspace (the built-in roles plus any custom ones) with their id, name, isBuiltin flag, and version.
Use when: You need to see existing roles or obtain a roleId and version before assigning, renaming, or deleting a role.
Don't use when: You want to list users (use identity_user_list instead), list policies (use identity_policy_list instead), or create a new role (use identity_role_create instead).
Arguments: Takes no arguments (empty object {}).
Returns: { roles: [{ id, name, isBuiltin, version }] }. Pass id as roleId to identity_role_assign, identity_role_rename, or identity_role_delete, and pass version as expectedVersion to identity_role_rename.
Side effects: None; read-only.
Fails when: Input validation fails (extra properties rejected), or the caller lacks role.manage (IdentityForbiddenError).
Keywords: list roles, access roles, permission groups. Example requests: "what roles exist?", "show me all workspace roles"`,
    sideEffects: "none",
    authorization: { permission: ROLE_MANAGE },
    inputSchema: NO_INPUT_SCHEMA,
  },
  {
    name: "identity_policy_list",
    purpose: "List the workspace's built-in and custom policies with their IDs, flags, and versions.",
    description: `Lists all policies in the workspace (built-in and custom) with their id, version, name, description, isBuiltin, and isFrozen flags.
Use when: You need to inspect existing policies or look up a policyId and version before updating, deleting, or attaching a policy to a user.
Don't use when: You want to list roles (use identity_role_list instead), list users (use identity_user_list instead), or create a new policy (use identity_policy_create instead).
Arguments: Takes no arguments (empty object {}).
Returns: { policies: [{ id, version, name, isBuiltin, isFrozen, description? }] }. Pass id as policyId to identity_policy_update, identity_policy_delete, or identity_policy_attach, and pass version as expectedVersion to identity_policy_update.
Side effects: None; read-only.
Fails when: Input validation fails (extra properties rejected), or the caller lacks role.manage (IdentityForbiddenError).
Keywords: list policies, permission policies, access rules. Example requests: "show me all policies", "which access policies are available?"`,
    sideEffects: "none",
    authorization: { permission: ROLE_MANAGE },
    inputSchema: NO_INPUT_SCHEMA,
  },
  {
    name: "identity_user_create",
    purpose: "Create a new human operator user account with a username and initial password.",
    description: `Creates a new human operator user by minting a fresh active principal and its hashed credential row together.
Use when: You need to add a new human operator account to the workspace.
Don't use when: You want to edit an existing user's email (use identity_user_update_email instead), change an existing username (use identity_user_change_username instead), re-enable a disabled user (use identity_user_enable instead), or grant permissions to an existing user (use identity_role_assign or identity_policy_attach instead).
Arguments: username (required login name, trimmed, lowercased, and Unicode-NFC-normalized before storage, unique per workspace) and optional email. The approval-gated tool collects the initial password in a secure form. The direct registration requires password in its input.
Returns: { user: { principalId, version, username, status, roleIds, email? } } where roleIds starts as [] and status is "active". The approval-gated tool also returns created: true on success or created: false when no user was created. Use principalId with identity_role_assign or identity_policy_attach to grant permissions.
Side effects: The approval-gated tool opens a password form. Successful creation saves a new kind="user" principal and its hashed credential in durable storage. Does not assign any roles or permissions; never stores or returns the plaintext password.
Fails when: Input fails schema validation, the caller lacks user.manage (IdentityForbiddenError), username or password is blank or violates password policy (IdentityValidationError), or the normalized username is already in use (IdentityConflictError). Passing a password to the approval-gated tool gives IDENTITY_PASSWORD_NOT_ACCEPTED. That tool reports failed saves as ToolInputError.
Keywords: create user, add teammate, new account. Example requests: "create a new admin account for Sam", "add a user named alex"`,
    sideEffects: MUTATES_DURABLE_STATE,
    authorization: { permission: USER_MANAGE },
    inputSchema: {
      ...CLOSED_OBJECT_SCHEMA,
      required: ["username", "password"],
      properties: {
        username: {
          type: "string",
          minLength: 1,
          description: "Login name. Stored lowercased and Unicode-NFC-normalized, and unique per workspace on that normalized form.",
        },
        password: {
          type: "string",
          minLength: 1,
          description: "Initial password. Hashed with argon2id before storage; never stored or returned in plaintext.",
        },
        email: { type: "string", description: "Optional contact email." },
      },
    },
  },
  {
    name: "identity_user_update_email",
    purpose: "Set or clear an existing operator user's contact email address.",
    inputExample: { principalId: EXAMPLE_PRINCIPAL_ID, email: "editor@example.test", expectedVersion: 1 },
    description: `Sets or clears an existing human operator user's email address using optimistic version checking.
Use when: You need to add, change, or clear the email address on an existing operator account.
Don't use when: You want to change a login username (use identity_user_change_username instead), create a new user (use identity_user_create instead), or reset a password.
Arguments: principalId (from identity_user_list or identity_user_create), expectedVersion (integer version returned by identity_user_list), and optional email (omitting email or passing "" clears the stored email).
Returns: { user: { principalId, version, username, status, roleIds, email? } } with the incremented version (email is omitted when cleared).
Side effects: Updates the user's email and increments version in durable storage. Does not change username, password, roles, or active sessions.
Fails when: expectedVersion is missing (Error) or stale (VERSION_CONFLICT), input fails schema validation, the caller lacks user.manage for another user or both user.manage and member.manage for their own profile (IdentityForbiddenError), the target user does not exist (IdentityNotFoundError), or a non-owner tries to edit an owner account (OwnerRequiredError).
Keywords: update email, change user email, remove email. Example requests: "change Jordan's email address", "clear my contact email"
There is no password-reset tool. The owner resets a user's password from the Users screen in the admin (Reset password).`,
    sideEffects: MUTATES_DURABLE_STATE,
    authorization: { permission: USER_MANAGE, orPermission: "member.manage" },
    inputSchema: {
      ...CLOSED_OBJECT_SCHEMA,
      required: ["principalId", "expectedVersion"],
      properties: {
        principalId: PRINCIPAL_ID_SCHEMA,
        email: { type: "string", description: "The new email. Omit it or pass an empty string to clear the stored value." },
        expectedVersion: editorBasisSchema({ readTool: "identity_user_list", noun: "user" }),
      },
    },
  },
  {
    name: "identity_user_change_username",
    purpose: "Change an existing operator user's login username.",
    inputExample: { principalId: EXAMPLE_PRINCIPAL_ID, username: "morgan-editor", expectedVersion: 1 },
    description: `Changes an operator user's login username and records a transactional rename audit entry.
Use when: You need to rename an existing operator user's login handle while keeping their account, roles, email, and sessions intact.
Don't use when: You want to update a user's email (use identity_user_update_email instead), create a new user (use identity_user_create instead), or rename a role (use identity_role_rename instead).
Arguments: principalId (from identity_user_list), username (required non-blank new login name, trimmed, lowercased, and Unicode-NFC-normalized), and expectedVersion (integer version returned by identity_user_list).
Returns: { user: { principalId, version, username, status, roleIds, email? } } with the normalized username and incremented version.
Side effects: Updates the user's username, increments version, and appends a username-change audit record in durable storage. Does not change email, password, principalId, roles, or existing sessions.
Fails when: expectedVersion is missing (Error) or stale (VERSION_CONFLICT), input fails schema validation, username changes are unconfigured (Error), the caller lacks user.manage even for self edits (IdentityForbiddenError), the user is missing (IdentityNotFoundError), a non-owner targets an owner account (OwnerRequiredError), the normalized username is blank (IdentityValidationError), the target user is in Trash (IdentityConflictError with code USER_IN_TRASH), or the requested username is already taken by an active or trashed user (IdentityConflictError with code RESOURCE_CONFLICT or USERNAME_IN_TRASH).
Keywords: change username, rename user, update login name. Example requests: "change Morgan's username to morgan-editor", "rename a team member's login"`,
    sideEffects: MUTATES_DURABLE_STATE,
    authorization: { permission: USER_MANAGE },
    inputSchema: {
      ...CLOSED_OBJECT_SCHEMA, required: ["principalId", "username", "expectedVersion"],
      properties: {
        principalId: PRINCIPAL_ID_SCHEMA, username: {
          type: "string", minLength: 1,
          description: "New login name. Trimmed, lowercased and Unicode NFC normalized; unique per workspace, including users in Trash."
        },
        expectedVersion: editorBasisSchema({ readTool: "identity_user_list", noun: "user" }),
      },
    },
  },
  {
    name: "identity_user_disable",
    purpose: "Disable an operator user account to revoke its access without deleting audit history.",
    inputExample: { principalId: EXAMPLE_PRINCIPAL_ID },
    description: `Disables an operator user account, revoking their access while keeping the principal record for the audit trail.
Use when: You need to remove or suspend a teammate's operator access (principals are never hard-deleted).
Don't use when: You want to restore a disabled user's access (use identity_user_enable instead), delete a role (use identity_role_delete instead), or look up who exists first (use identity_user_list instead).
Arguments: principalId (required; obtain from identity_user_list).
Returns: { user: { principalId, version, username, status, roleIds, email? } } with status "disabled".
Side effects: Sets the principal's status to "disabled" and records disabledAt in durable storage; calling on an already-disabled user is an idempotent no-op. Does not hard-delete the principal or audit records.
Fails when: Input fails schema validation, the caller lacks user.manage (IdentityForbiddenError), the principal is missing (IdentityNotFoundError), the target is the seeded owner, disabling them would leave zero active owners, or a non-owner targets an owner account (OwnerRequiredError). The host account guard refuses self-disable (SELF_DELETE) and protected account changes (OWNER_REQUIRED) as ToolInputError.
Keywords: disable user, revoke access, suspend account. Example requests: "remove Sam's access to the workspace", "deactivate an old admin account"`,
    sideEffects: MUTATES_DURABLE_STATE,
    authorization: { permission: USER_MANAGE },
    inputSchema: PRINCIPAL_ONLY_INPUT_SCHEMA,
  },
  {
    name: "identity_user_enable",
    purpose: "Re-enable a previously disabled human operator user account.",
    inputExample: { principalId: EXAMPLE_PRINCIPAL_ID },
    description: `Re-enables a previously disabled human (kind="user") operator account so they can access the workspace again.
Use when: You need to restore access for an existing disabled human user.
Don't use when: You want to suspend a user (use identity_user_disable instead), create a brand-new user (use identity_user_create instead), or grant new roles to an active user (use identity_role_assign instead).
Arguments: principalId (required; obtain from identity_user_list).
Returns: { user: { principalId, version, username, status, roleIds, email? } } with status "active".
Side effects: Sets the principal's status to "active" and clears disabledAt in durable storage; calling on an already-active user is an idempotent no-op. Does not modify roles, email, or password.
Fails when: Input fails schema validation, the caller lacks user.manage (IdentityForbiddenError), the principal is missing (IdentityNotFoundError), the target is not a kind="user" principal (IdentityValidationError), or a non-owner targets an owner account (OwnerRequiredError). The host account guard reports a protected-account refusal as OWNER_REQUIRED (ToolInputError).
Keywords: enable user, reactivate account, restore access. Example requests: "re-enable Jordan's account", "turn Alex's login back on"`,
    sideEffects: MUTATES_DURABLE_STATE,
    authorization: { permission: USER_MANAGE },
    inputSchema: PRINCIPAL_ONLY_INPUT_SCHEMA,
  },
  {
    name: "identity_role_create",
    purpose: "Create a new custom role with no policies attached yet.",
    description: `Creates a new custom role (isBuiltin: false) in the workspace.
Use when: You need to define a new named custom role before managing or assigning it.
Don't use when: You want to list existing roles (use identity_role_list instead), rename a role (use identity_role_rename instead), assign a role to a user (use identity_role_assign instead), or create a policy (use identity_policy_create instead).
Arguments: name (required non-blank human-readable role name; trimmed before saving).
Returns: { role: { id, name, isBuiltin, version } } with isBuiltin false and version 1. Pass id as roleId to identity_role_assign, identity_role_rename, or identity_role_delete.
Side effects: Saves a new custom role row in durable storage. Starts with no policies attached and confers no permissions (attaching policies to a role is not an agent-callable operation).
Fails when: Input fails schema validation, the caller lacks role.manage (IdentityForbiddenError), or name is blank/whitespace-only (IdentityValidationError).
Keywords: create role, new role, custom role. Example requests: "make a new role called Editors", "create a custom access role"`,
    sideEffects: MUTATES_DURABLE_STATE,
    authorization: { permission: ROLE_MANAGE },
    inputSchema: {
      ...CLOSED_OBJECT_SCHEMA,
      required: ["name"],
      properties: { name: REQUIRED_NAME_SCHEMA },
    },
  },
  {
    name: "identity_role_assign",
    purpose: "Assign an existing role to a human user to grant that role's permissions.",
    inputExample: { principalId: EXAMPLE_PRINCIPAL_ID, roleId: EXAMPLE_ROLE_ID },
    description: `Assigns an existing role to an existing human (kind="user") principal, conferring every permission carried by that role's policies.
Use when: You need to grant a user the permissions of an existing role (such as after creating a user with identity_user_create).
Don't use when: You want to attach a policy directly to a user (use identity_policy_attach instead), list available roles first (use identity_role_list instead), or remove a role from a user.
Arguments: principalId (user id from identity_user_list or identity_user_create) and roleId (role id from identity_role_list or identity_role_create).
Returns: { assigned: { principalId, roleId } } confirming the linked user and role.
Side effects: Saves a principal-role assignment row in durable storage. One-directional: cannot be undone by any tool, and never modifies the role's policies or other users.
Fails when: Input fails schema validation, the caller lacks role.manage (IdentityForbiddenError), the principal or role does not exist (IdentityNotFoundError), the target is not kind="user" (IdentityValidationError), a non-owner targets an owner account (OwnerRequiredError), or the role confers any permission the caller does not itself hold unconstrained (GrantExceedsIssuerError).
Keywords: assign role, grant permissions, give role. Example requests: "give Sam the editor role", "make Alex an admin"
There is no tool to remove a role from a user, and no unassign operation exists anywhere in this system yet; tell the owner rather than trying another tool.`,
    sideEffects: MUTATES_DURABLE_STATE,
    authorization: { permission: ROLE_MANAGE },
    inputSchema: {
      ...CLOSED_OBJECT_SCHEMA,
      required: ["principalId", "roleId"],
      properties: { principalId: PRINCIPAL_ID_SCHEMA, roleId: ROLE_ID_SCHEMA },
    },
  },
  {
    name: "identity_role_rename",
    purpose: "Rename an existing custom role.",
    inputExample: { roleId: EXAMPLE_ROLE_ID, name: "Editorial team", expectedVersion: 1 },
    description: `Renames an existing custom (non-built-in) role using optimistic version checking.
Use when: You need to change the display name of a custom role without changing its assignments or policies.
Don't use when: You want to create a new role (use identity_role_create instead), delete a role (use identity_role_delete instead), rename a policy (use identity_policy_update instead), or rename a user (use identity_user_change_username instead).
Arguments: roleId (from identity_role_list), name (required non-blank new name; trimmed), and expectedVersion (integer version returned by identity_role_list).
Returns: { role: { id, name, isBuiltin, version } } with the updated name and incremented version.
Side effects: Updates the role's name and increments version in durable storage. Does not change which users or policies are linked to the role.
Fails when: expectedVersion is missing (Error) or stale (VERSION_CONFLICT), input fails schema validation, the caller lacks role.manage (IdentityForbiddenError), the role is missing (IdentityNotFoundError), or the role is built-in (isBuiltin: true) or name is blank (IdentityValidationError).
Keywords: rename role, edit role name, update role. Example requests: "rename the Writers role to Editorial team", "change a custom role's name"`,
    sideEffects: MUTATES_DURABLE_STATE,
    authorization: { permission: ROLE_MANAGE },
    inputSchema: {
      ...CLOSED_OBJECT_SCHEMA,
      required: ["roleId", "name", "expectedVersion"],
      properties: { roleId: ROLE_ID_SCHEMA, name: REQUIRED_NAME_SCHEMA, expectedVersion: editorBasisSchema({ readTool: "identity_role_list", noun: "role" }) },
    },
  },
  {
    name: "identity_role_delete",
    purpose: "Delete an unused custom role.",
    inputExample: { roleId: EXAMPLE_ROLE_ID },
    description: `Permanently deletes a custom role that is not assigned to any principal.
Use when: You need to remove an unused custom role from the workspace.
Don't use when: You want to delete a policy (use identity_policy_delete instead), rename a role (use identity_role_rename instead), or disable a user (use identity_user_disable instead).
Arguments: roleId (required; obtain from identity_role_list and verify isBuiltin is false).
Returns: { deleted: { roleId } } on success. The approval-gated tool returns deleted: false if confirmation is refused.
Side effects: Permanently deletes the role row from durable storage. The approval-gated tool first asks the user to confirm. Does not modify any users or policies.
Fails when: Input fails schema validation, the caller lacks role.manage (IdentityForbiddenError), the role does not exist (IdentityNotFoundError), the role is built-in (IdentityValidationError), or the role is still assigned to at least one principal (IdentityConflictError). The approval-gated tool throws ToolInputError for a missing role or changed role or dependencies.
Keywords: delete role, remove role, drop custom role. Example requests: "delete the old test role", "remove an unused custom role"`,
    sideEffects: MUTATES_DURABLE_STATE,
    authorization: { permission: ROLE_MANAGE },
    inputSchema: {
      ...CLOSED_OBJECT_SCHEMA,
      required: ["roleId"],
      properties: { roleId: ROLE_ID_SCHEMA },
    },
  },
  {
    name: "identity_policy_create",
    purpose: "Create a new custom policy with no permissions attached yet.",
    description: `Creates a new custom, mutable policy (isBuiltin: false, isFrozen: false) with an optional description.
Use when: You need to create a named custom policy record in the workspace.
Don't use when: You want to list existing policies (use identity_policy_list instead), update a policy's name or description (use identity_policy_update instead), attach an existing policy to a user (use identity_policy_attach instead), or create a role (use identity_role_create instead).
Arguments: name (required non-blank policy name; trimmed) and optional description.
Returns: { policy: { id, version, name, isBuiltin, isFrozen, description? } } with isBuiltin false, isFrozen false, and version 1. Pass id as policyId to identity_policy_update, identity_policy_delete, or identity_policy_attach.
Side effects: Saves a new custom policy row in durable storage. Starts with zero permissions (adding permissions to a policy is human-UI-only, not agent-callable).
Fails when: Input fails schema validation, the caller lacks role.manage (IdentityForbiddenError), or name is blank/whitespace-only (IdentityValidationError).
Keywords: create policy, new policy, custom permission policy. Example requests: "create a new policy for editors", "add a custom access policy"`,
    sideEffects: MUTATES_DURABLE_STATE,
    authorization: { permission: ROLE_MANAGE },
    inputSchema: {
      ...CLOSED_OBJECT_SCHEMA,
      required: ["name"],
      properties: {
        name: REQUIRED_NAME_SCHEMA,
        description: { type: "string", description: "Optional human-readable description." },
      },
    },
  },
  {
    name: "identity_policy_update",
    purpose: "Rename or update the description of a custom, non-frozen policy.",
    inputExample: { policyId: EXAMPLE_POLICY_ID, description: "Publishing access for the editorial team", expectedVersion: 1 },
    description: `Updates the name and/or description of a custom, non-frozen policy using optimistic version checking.
Use when: You need to rename a custom policy or change its human-readable description.
Don't use when: You want to create a policy (use identity_policy_create instead), delete a policy (use identity_policy_delete instead), attach a policy to a user (use identity_policy_attach instead), or rename a role (use identity_role_rename instead).
Arguments: policyId (from identity_policy_list), expectedVersion (integer version from identity_policy_list), and at least one of name (non-blank if provided; omit to leave unchanged) or description (omit to leave unchanged).
Returns: { policy: { id, version, name, isBuiltin, isFrozen, description? } } with the updated fields and incremented version.
Side effects: Updates the policy's name and/or description and increments version in durable storage. Does not change the policy's permissions or which users/roles reference it.
Fails when: expectedVersion is missing (Error) or stale (VERSION_CONFLICT), input fails schema validation, the caller lacks role.manage (IdentityForbiddenError), the policy does not exist (IdentityNotFoundError), or the policy is built-in or frozen, neither name nor description is supplied, or name is blank (IdentityValidationError).
Keywords: update policy, rename policy, edit policy description. Example requests: "change the description on the editorial policy", "rename a custom policy"`,
    sideEffects: MUTATES_DURABLE_STATE,
    authorization: { permission: ROLE_MANAGE },
    inputSchema: {
      ...CLOSED_OBJECT_SCHEMA,
      required: ["policyId", "expectedVersion"],
      properties: {
        policyId: POLICY_ID_SCHEMA,
        name: { type: "string", minLength: 1, description: "New name. Omit to leave unchanged." },
        description: { type: "string", description: "New description. Omit to leave unchanged." },
        expectedVersion: editorBasisSchema({ readTool: "identity_policy_list", noun: "policy" }),
      },
    },
  },
  {
    name: "identity_policy_delete",
    purpose: "Delete an unused custom, non-frozen policy and its own permission rows.",
    inputExample: { policyId: EXAMPLE_POLICY_ID },
    description: `Permanently deletes a custom, non-frozen policy along with its own permission rows when nothing references it.
Use when: You need to remove an unused custom policy from the workspace.
Don't use when: You want to delete a role (use identity_role_delete instead), edit a policy (use identity_policy_update instead), or list policies first (use identity_policy_list instead).
Arguments: policyId (required; obtain from identity_policy_list and verify isBuiltin and isFrozen are false).
Returns: { deleted: { policyId } } on success. The approval-gated tool returns deleted: false if confirmation is refused.
Side effects: Deletes the policy's own policy_permissions rows and its policy row in one transaction. The approval-gated tool first asks the user to confirm. Does not affect other policies, roles, or users.
Fails when: Input fails schema validation, the caller lacks role.manage (IdentityForbiddenError), the policy does not exist (IdentityNotFoundError), the policy is built-in or frozen (IdentityValidationError), or the policy is still referenced by any role or attached to any user (IdentityConflictError). The approval-gated tool throws ToolInputError for a missing policy or changed policy or dependencies.
Keywords: delete policy, remove policy, drop custom policy. Example requests: "delete the unused draft policy", "remove a custom policy"`,
    sideEffects: MUTATES_DURABLE_STATE,
    authorization: { permission: ROLE_MANAGE },
    inputSchema: {
      ...CLOSED_OBJECT_SCHEMA,
      required: ["policyId"],
      properties: { policyId: POLICY_ID_SCHEMA },
    },
  },
  {
    name: "identity_policy_attach",
    purpose: "Attach an existing policy directly to a human user to grant its permissions.",
    inputExample: { principalId: EXAMPLE_PRINCIPAL_ID, policyId: EXAMPLE_POLICY_ID },
    description: `Attaches an existing policy directly to a single human (kind="user") principal, granting every permission the policy carries.
Use when: You need to grant a specific user the permissions of an existing policy directly rather than through a role.
Don't use when: You want to grant a role to a user (use identity_role_assign instead), list policies first (use identity_policy_list instead), or remove a policy from a user (no detach operation exists).
Arguments: principalId (user id from identity_user_list or identity_user_create) and policyId (policy id from identity_policy_list or identity_policy_create).
Returns: { attached: { principalId, policyId } } confirming the linked user and policy.
Side effects: Saves a principal-policy attachment row in durable storage for that single user. One-directional (no detach tool); does not modify the policy or any other user.
Fails when: Input fails schema validation, the caller lacks role.manage (IdentityForbiddenError), the principal or policy does not exist (IdentityNotFoundError), the target is not kind="user" (IdentityValidationError), a non-owner targets an owner account (OwnerRequiredError), or the policy confers any permission the caller does not itself hold unconstrained (GrantExceedsIssuerError).
Keywords: attach policy, grant policy, direct permissions. Example requests: "attach the publishing policy to Sam", "give Alex this permission policy directly"`,
    sideEffects: MUTATES_DURABLE_STATE,
    authorization: { permission: ROLE_MANAGE },
    inputSchema: {
      ...CLOSED_OBJECT_SCHEMA,
      required: ["principalId", "policyId"],
      properties: { principalId: PRINCIPAL_ID_SCHEMA, policyId: POLICY_ID_SCHEMA },
    },
  },
];
