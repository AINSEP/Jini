import type { AgentToolDefinition as SharedAgentToolDefinition } from "@jini-ai/core";
/**
 * Members' agent catalog declares permissions; registration handlers check them before reads or
 * writes because member domain functions do not authorize internally. Create/profile updates
 * share the admin surface's gate. Consent, billing/entitlement writes and member sign-in
 * redemption remain excluded: they have no operator review path or mint a member's session.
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
    description: "Creates a pending site visitor member by email, with an optional name. Returns {member}. Use to add a member to the roster without sending mail. Does not verify their email, grant consent or a subscription, or issue a sign-in token/session. Existing email addresses and malformed input are refused. Requires member.manage; use members_request_magic_link separately to send a sign-in link.",
    sideEffects: DURABLE_MUTATION, authorization: { permission: MEMBER_MANAGE_PERMISSION },
    inputSchema: { type: "object", additionalProperties: false, required: ["email"], properties: {
      email: { type: "string", minLength: 1 }, name: { type: "string", minLength: 1 },
    } },
  },
  {
    name: "members_update_profile",
    description: "Updates a site visitor member's public display name by memberId. Returns {member} with its new version. Leaves email, verification, status, subscriptions and operator-only notes unchanged. Call to edit a member profile; missing members, blank names and denied member.manage permission are refused.",
    sideEffects: DURABLE_MUTATION, authorization: { permission: MEMBER_MANAGE_PERMISSION },
    inputSchema: { type: "object", additionalProperties: false, required: ["memberId", "name"], properties: {
      memberId: MEMBER_ID_SCHEMA, name: { type: "string", minLength: 1 },
    } },
  },
  {
    name: "members_list",
    description:
      "Lists the workspace's members (any status: pending/active/disabled), one page at a time. Read-only. Call this to find a member's id before getting details or disabling them. When more members exist the result has a non-null nextCursor and a `more` note: call again with cursor set to nextCursor.",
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
    description: "Fetches a single member's details by id. Read-only.",
    sideEffects: "none",
    authorization: { permission: MEMBER_MANAGE_PERMISSION },
    inputSchema: MEMBER_ID_ONLY_INPUT_SCHEMA,
  },
  {
    name: "members_delete",
    description: "Moves a member to Trash and revokes their sessions and sign-in links. Restore with trash_restore_item; permanent deletion uses the existing Trash confirmation flow.",
    sideEffects: DURABLE_MUTATION,
    authorization: { permission: MEMBER_MANAGE_PERMISSION },
    inputSchema: MEMBER_ID_ONLY_INPUT_SCHEMA,
  },
  {
    name: "members_disable",
    description:
      "Disables a member, revoking their access and every one of their live sessions. Use members_delete to move a member to Trash instead. Idempotent — disabling an already-disabled member is a no-op. There is no agent-callable re-enable tool for members (unlike identity users) because the admin UI does not expose one either.",
    sideEffects: DURABLE_MUTATION,
    authorization: { permission: MEMBER_MANAGE_PERMISSION },
    inputSchema: MEMBER_ID_ONLY_INPUT_SCHEMA,
  },
  {
    name: "members_request_magic_link",
    description:
      "Requests (or resends) a passwordless sign-in link for a member's email — the same 'resend sign-in link' action available in the admin UI. Returns {delivered, mailDeliveryAvailable:true}: delivered:true means the mail provider accepted the link, not that it reached the inbox; delivered:false means no provider accepted it (disabled member, test-mode capture or a provider failure). Refuses with MEMBERS_SIGN_IN_UNAVAILABLE when email or the site address is not set up; check system_get_mail_status. Rate-limited per email; malformed addresses and denied permission are refused.",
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
