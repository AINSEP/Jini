import type { AgentToolDefinition as SharedAgentToolDefinition } from "@jini-ai/core";
/**
 * @file The Members agent-tool catalog (ADR-030/ADR-PIPE-013), instantiating SPEC-016 REQ-22's
 * naming/callability convention for this domain — the same shape `forms/agent-tools.ts` and
 * `Jini packages/user-management/src/server/agent-tools.ts` use, including the `inputSchema` contract.
 *
 * Purpose:
 * A static, in-process catalog describing every agent-callable tool this domain exposes and the
 * permission each carries. Every entry maps 1:1 onto a real operation the admin HTTP surface
 * (`server/routes/admin/members/*.ts`) already exposes to a human operator — not merely onto a
 * `write-service.ts` export. That distinction matters here specifically: see the deliberate
 * absences below.
 *
 * Deliberate absences (the point of a catalog, not an oversight):
 * Owner 2026-10-09 supersedes the profile/create exclusion below for this CRUD pass;
 * billing and authentication exclusions remain binding. Historical rationale is retained.
 * - `updateProfile`, `compSubscription`, `setSubscriptionStatus` (`write-service.ts`) have NO
 *   admin HTTP route at all today — the host's members composition module wires exactly 4 admin registrars
 *   (list/get/disable/request-magic-link) plus 2 public sign-in routes, nothing else. Wiring an
 *   agent tool for a write-service function the admin UI does not yet expose would give the
 *   assistant MORE capability than a human clicking through the admin screens has today — the
 *   opposite of this pattern's own premise (the tool is gated by "the SAME gate the human admin
 *   routes use," which presupposes a human admin route exists to share a gate with). Promoting
 *   these three to tools is a decision for whoever ships their admin routes, not this pass.
 * - `requestConsent`/`confirmConsent`/`revokeConsent`/`checkConsent` (`consent-service.ts`) are
 *   excluded for the same "no admin route" reason, with extra weight: these are the INV-NEW-02
 *   consent-ledger chokepoint (the ONLY path that may ever assert `status: 'granted'`), and the
 *   dispatch directive for this pass explicitly calls out consent/unsubscribe operations in
 *   Members as deserving "the same scrutiny as Identity's password reset." No admin surface
 *   reviews or exposes them today, so an agent must not gain a capability with no human-reachable
 *   equivalent to compare it against.
 * - `completeSignIn` is the MEMBER's own self-service session-mint (consumes a magic-link token,
 *   authenticates as that member) — never an operator action, and has no admin route. A tool that
 *   let an assistant complete a sign-in "on behalf of" a member would let it authenticate as an
 *   arbitrary member, which is an account-access primitive in the same family Identity's
 *   `resetUserPassword` exclusion warns about, just reached from the other side (session-minting
 *   instead of password-setting).
 * - No `members_comp_subscription`/`members_set_subscription_status`: see the write-service
 *   bullet above — these two also touch billing/entitlement state with no admin UI review path.
 *
 * How it relates to the project:
 * `assistant/tool-registrations.ts` maps these entries into `@jini-ai/core` `ToolRegistration`s.
 * Members' own `write-service.ts` does NOT call `authorize()` internally — `MembersWriteServiceDeps`
 * has no `authorize` field at all, and every admin route (`disable.ts`/`list.ts`/`get-by-id.ts`/
 * `request-magic-link.ts`) calls `deps.authorize()` itself, directly, before calling into the
 * write-service or repo. `tool-registrations.ts`'s handlers mirror that exact sequence rather than
 * relying on a self-enforcing domain function the way Forms/Identity do — see that file's Members
 * section header for the full disclosure.
 *
 * Architectural role:
 * `members` domain declaration. Performs no I/O and no enforcement itself.
 */

const MEMBER_MANAGE_PERMISSION = "member.manage" as const;

const DURABLE_MUTATION = "mutates-durable-state" as const;

export type AgentToolSideEffect = "none" | typeof DURABLE_MUTATION | "mints-token";

/**
 * JSON Schema for this tool's `input`, published to the model via `ToolDescriptor.inputSchema`
 * (`assistant/tool-registrations.ts`, which refuses to wire any tool lacking one).
 */
export type AgentToolDefinition = SharedAgentToolDefinition & { sideEffects: AgentToolSideEffect };

/** A member's id, as returned by `content_read.member` (the single card `members_list` and
 *  `members_get_by_id` collapsed into on 2026-09-08 — it dispatches on `memberId`'s presence). */
const EXAMPLE_MEMBER_ID = "example-member";
const MEMBER_ID_SCHEMA = {
  type: "string",
  minLength: 1,
  description: "The member's id. Get it from {{read:member}} — omit memberId to list every member, or supply one to fetch that member.",
} as const;

/** The input shape shared by `members_get_by_id`/`members_disable` — exactly `{memberId}`. */
const MEMBER_ID_ONLY_INPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["memberId"],
  properties: { memberId: MEMBER_ID_SCHEMA },
} as const;

/** Members' fixed agent-tool catalog. */
export const membersAgentToolCatalog: AgentToolDefinition[] = [
  {
    name: "members_create",
    inputExample: { email: "reader@example.test", name: "Morgan Reader" },
    purpose: "Create a pending site visitor member account by email without sending mail.",
    description: `Creates a pending site visitor member account by email, with an optional display name.
Use when: Adding a new site visitor member to the roster before or without emailing them a sign-in link.
Don't use when: Sending a passwordless sign-in link (use members_request_magic_link), editing an existing member's name (use members_update_profile), or creating an admin operator account (use identity_user_create).
Arguments: Pass email (required, trimmed and lowercased) and optional name (non-empty display name).
Returns: {member} containing id, email, status ("pending"), createdAt, updatedAt, version, and optional name and emailVerifiedAt.
Side effects: Creates a member principal and pending member record; does not send email, verify the address, grant consent or subscriptions, or mint a sign-in token or session.
Fails when: Caller lacks member.manage (MEMBERS_FORBIDDEN), email is malformed or name is invalid (MEMBERS_VALIDATION_FAILED), or a member with that email already exists including in Trash (MEMBERS_CONFLICT).
Keywords: add member, new subscriber, create visitor account. Example requests: "Add a new member with this email address." "Create a site member account for Morgan Reader without emailing them."`,
    sideEffects: DURABLE_MUTATION, authorization: { permission: MEMBER_MANAGE_PERMISSION },
    inputSchema: { type: "object", additionalProperties: false, required: ["email"], properties: {
      email: { type: "string", minLength: 1 }, name: { type: "string", minLength: 1 },
    } },
  },
  {
    name: "members_update_profile",
    inputExample: { memberId: EXAMPLE_MEMBER_ID, name: "Morgan Reader" },
    purpose: "Update a site visitor member's public display name by member id.",
    description: `Updates a site visitor member's public display name by memberId.
Use when: Renaming or correcting the public display name on an existing site member's profile.
Don't use when: Creating a new member (use members_create), finding a member's id first (use members_list), or disabling or removing a member (use members_disable or members_delete).
Arguments: Pass memberId (obtain from members_list or members_get_by_id) and name (required non-blank display name).
Returns: {member} containing id, email, status, createdAt, updatedAt, incremented version, and optional name and emailVerifiedAt.
Side effects: Updates the member's name, updatedAt, and version; leaves email, email verification, status, subscriptions, operator notes, and extension fields unchanged.
Fails when: Caller lacks member.manage (MEMBERS_FORBIDDEN), memberId does not exist (MEMBERS_NOT_FOUND), or name is blank or invalid (MEMBERS_VALIDATION_FAILED).
Keywords: rename member, edit profile, change member name. Example requests: "Change this member's display name to Morgan Reader." "Update the name on a subscriber's profile."`,
    sideEffects: DURABLE_MUTATION, authorization: { permission: MEMBER_MANAGE_PERMISSION },
    inputSchema: { type: "object", additionalProperties: false, required: ["memberId", "name"], properties: {
      memberId: MEMBER_ID_SCHEMA, name: { type: "string", minLength: 1 },
    } },
  },
  {
    name: "members_list",
    purpose: "List site visitor members across pending, active, and disabled statuses one page at a time.",
    description: `Lists the workspace's site visitor members (pending, active, and disabled) one page at a time.
Use when: Browsing the member roster or finding a member's id before reading, updating, disabling, or deleting them.
Don't use when: You already know the memberId and want one record (use members_get_by_id), or you want admin operator accounts (use identity_user_list).
Arguments: All optional — pass cursor (nextCursor from a previous page) or legacy afterId (a known member id; do not pass both), and limit (1-100, default 100).
Returns: {members} array of {id, email, status, createdAt, updatedAt, version, name?, emailVerifiedAt?} plus paging fields (nextCursor and a more note when additional pages exist).
Side effects: None; read-only.
Fails when: Caller lacks member.manage (MEMBERS_FORBIDDEN), or pagination input is malformed (ToolInputError), including passing both cursor and afterId or an unknown afterId.
Keywords: member list, site subscribers, visitor roster. Example requests: "Show me all the people signed up as members." "List our site members so I can find someone's account."`,
    sideEffects: "none",
    authorization: { permission: MEMBER_MANAGE_PERMISSION },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: [],
      properties: {
        cursor: { type: "string", description: "nextCursor from the previous call. Omit for the first page." },
        afterId: { type: "string", description: "Older form of cursor: a previously-seen member id; the page starts after it. Prefer cursor." },
        limit: { type: "integer", minimum: 1, maximum: 100, clamp: true, description: "Max rows to return (1-100). Defaults to the repo's own default page size." },
      },
    },
  },
  {
    name: "members_get_by_id",
    inputExample: { memberId: EXAMPLE_MEMBER_ID },
    purpose: "Fetch a single site visitor member's account details by member id.",
    description: `Fetches a single site visitor member's details by memberId.
Use when: Inspecting one member's status, email, verification time, name, or version when you already have their memberId.
Don't use when: You need to browse or look up a member without their id (use members_list).
Arguments: Pass memberId (obtain from members_list).
Returns: {member} containing id, email, status, createdAt, updatedAt, version, and optional name and emailVerifiedAt.
Side effects: None; read-only.
Fails when: Caller lacks member.manage (MEMBERS_FORBIDDEN), memberId is missing or invalid (ToolInputError), or no member with that id exists (MEMBERS_NOT_FOUND).
Keywords: member details, look up member, check member status. Example requests: "Show me the account details for this member id." "Check whether this member's email is verified."`,
    sideEffects: "none",
    authorization: { permission: MEMBER_MANAGE_PERMISSION },
    inputSchema: MEMBER_ID_ONLY_INPUT_SCHEMA,
  },
  {
    name: "members_delete",
    inputExample: { memberId: EXAMPLE_MEMBER_ID },
    purpose: "Move a site visitor member to Trash and revoke their sessions and sign-in links.",
    description: `Moves a site visitor member to Trash and atomically revokes their live sessions and sign-in links.
Use when: Removing a member from the active roster by moving them to Trash (reversible via trash_restore_item).
Don't use when: Suspending a member's access in place without moving them to Trash (use members_disable).
Arguments: Pass memberId (obtain from members_list or members_get_by_id).
Returns: {deleted: true}.
Side effects: Marks the member as trashed, revokes all active sessions and sign-in credentials, and hides them from normal member reads; does not permanently purge the record (use Trash restore or purge flows).
Fails when: Caller lacks member.manage (MEMBERS_FORBIDDEN), member Trash is unavailable in the runtime (MEMBERS_VALIDATION_FAILED), memberId is missing or already trashed (MEMBERS_NOT_FOUND), or the member changed concurrently (MEMBERS_CONFLICT).
Keywords: delete member, remove subscriber, trash member account. Example requests: "Delete this member and move them to the trash." "Remove this visitor's membership account."`,
    sideEffects: DURABLE_MUTATION,
    authorization: { permission: MEMBER_MANAGE_PERMISSION },
    inputSchema: MEMBER_ID_ONLY_INPUT_SCHEMA,
  },
  {
    name: "members_disable",
    inputExample: { memberId: EXAMPLE_MEMBER_ID },
    purpose: "Disable a site visitor member account and revoke all of their live sessions.",
    description: `Disables a site visitor member, setting their status to disabled and revoking every live session.
Use when: Blocking or suspending a member's access while keeping their record out of Trash.
Don't use when: Moving a member to Trash (use members_delete), or disabling an admin operator user (use identity_user_disable).
Arguments: Pass memberId (obtain from members_list or members_get_by_id).
Returns: {member} containing id, email, status ("disabled"), createdAt, updatedAt, version, and optional name and emailVerifiedAt.
Side effects: Sets status to disabled, records credentialsRevokedAt, increments version, and revokes all live sessions; idempotent if already disabled (reverse with members_enable).
Fails when: Caller lacks member.manage (MEMBERS_FORBIDDEN), memberId is invalid (ToolInputError), or no member with that id exists (MEMBERS_NOT_FOUND).
Keywords: disable member, suspend visitor, block member access. Example requests: "Disable this member so they can't log in anymore." "Suspend a subscriber's account and end their active sessions."`,
    sideEffects: DURABLE_MUTATION,
    authorization: { permission: MEMBER_MANAGE_PERMISSION },
    inputSchema: MEMBER_ID_ONLY_INPUT_SCHEMA,
  },
  {
    name: "members_enable",
    inputExample: { memberId: EXAMPLE_MEMBER_ID },
    purpose: "Re-enable a disabled site visitor member account so they can sign in again.",
    description: `Re-enables a disabled site visitor member so they can sign in again.
Use when: Restoring access for a member who was disabled.
Don't use when: Restoring a member from Trash (use trash_restore_item), or enabling an admin operator user.
Arguments: Pass memberId (obtain from members_list or members_get_by_id).
Returns: {member} containing id, email, status ("active", or "pending" if they never verified their email or had a password), createdAt, updatedAt, version, and optional name and emailVerifiedAt.
Side effects: Changes a disabled member's status and increments version; does not send email or restore revoked sessions. A member who is not disabled is returned unchanged.
Fails when: Caller lacks member.manage (MEMBERS_FORBIDDEN), memberId is invalid (ToolInputError), no member with that id exists (MEMBERS_NOT_FOUND), or the member changed concurrently (MEMBERS_CONFLICT).
Keywords: enable member, unblock visitor, restore member access. Example requests: "Re-enable this member." "Let this suspended subscriber sign in again."`,
    sideEffects: DURABLE_MUTATION,
    authorization: { permission: MEMBER_MANAGE_PERMISSION },
    inputSchema: MEMBER_ID_ONLY_INPUT_SCHEMA,
  },
  {
    name: "members_request_magic_link",
    inputExample: { email: "reader@example.test" },
    purpose: "Send or resend a passwordless sign-in link and code to a member's email after human confirmation.",
    description: `Requests or resends a passwordless sign-in link and six-digit code for a member's email address, after a browser confirmation card showing that address.
Use when: Helping a member sign in by sending a fresh passwordless login email, matching the admin UI's resend sign-in link action.
Don't use when: Creating a pending member record without sending mail (use members_create), or checking whether site email delivery is configured (use system_get_mail_status).
Arguments: Pass email (required member email address) and optional redirectPath (local relative path starting with "/"; unsafe or non-local paths are ignored).
Returns: {delivered, mailDeliveryAvailable: true}; delivered:true means the mail provider accepted the message (not inbox delivery), and delivered:false means no provider accepted it (disabled/trashed member, test capture, or provider failure). Returns {delivered:false, cancelled, reason?, note} if the card is declined, expires or the run ends.
Side effects: Opens a human confirmation card and changes nothing if declined or cancelled. On confirmation, for eligible addresses, saves a single-use hashed challenge token and code and sends transactional email; does not create a member record or session in this call. A new address may receive a sign-in challenge.
Fails when: Caller lacks member.manage (MEMBERS_FORBIDDEN), email is blank or malformed (MEMBERS_VALIDATION_FAILED), per-email rate limit is exceeded (MEMBERS_RATE_LIMITED), site email or canonical site origin is not configured (MEMBERS_SIGN_IN_UNAVAILABLE), or approval is unavailable.
Keywords: resend login link, magic link email, passwordless sign in. Example requests: "Send a fresh sign-in link to this member's email." "A subscriber can't log in, can you resend their magic link?"`,
    sideEffects: DURABLE_MUTATION,
    authorization: { permission: MEMBER_MANAGE_PERMISSION },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["email"],
      properties: {
        email: { type: "string", description: "The member's email address." },
        redirectPath: { type: "string", description: "Optional relative path to redirect to after a successful sign-in." },
      },
    },
  },
];

export type { AgentToolActorClassRule } from "@jini-ai/core";
