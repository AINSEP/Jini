/**
 * @file The Comments agent-tool catalog, instantiating the
 * naming/callability convention for this domain — the same shape `forms/agent-tools.ts`
 * and `Jini packages/user-management/src/server/agent-tools.ts` use, including the `inputSchema` contract.
 *
 * Purpose:
 * A static, in-process catalog describing every agent-callable tool this domain exposes and the
 * permission each carries. Every entry maps 1:1 onto a real exported operation of
 * `write-service.ts` or `settings.ts` — this catalog never names an operation the domain cannot
 * perform.
 *
 * Deliberate absences (the point of a catalog, not an oversight):
 * - Permanent removal is exposed separately by `comments_purge_comment` in the human-confirmed
 *   `permanent-delete` contributor (owner Q1, 2026-10-01). This catalog owns reversible moderation;
 *   that contributor owns the confirmation card and `comments.delete.force` gate.
 * - No tool wraps `CommentIngressPolicy.submit` (the public visitor-submission path) or any
 *   spam-classifier feedback (`SpamCheckPort.report`) — those are not admin/operator surfaces at
 *   all, they are the anonymous-visitor ingress boundary and a classifier-training seam
 *   respectively; there is no "admin UI section" for either for this catalog to mirror.
 *
 * A residual risk worth naming rather than hiding: `Jini packages/user-management/src/server/agent-tools.ts`'s own header notes an
 * assistant is reachable by prompt injection through ordinary operator content, and names "a
 * comment" as the paradigmatic example. The moderation tools below (`approve`/`mark_spam`/`trash`/
 * `restore`) act on exactly that content. This catalog does not withhold them — moderating comments
 * IS the domain's core admin-UI functionality, every action here is reversible (trash <-> restore,
 * approve <-> mark_spam), and the permission gate a human moderator would need is the
 * identical gate a tool call must pass — but a reviewer should know the risk was considered, not
 * assume it wasn't. `purge` above is exactly the one action in this ladder where "reversible" stops
 * being true, which is why it alone is withheld.
 *
 * How it relates to the project:
 * `assistant/tool-registrations.ts` maps these entries into `@jini-ai/core` `ToolRegistration`s.
 * Unlike Forms/Identity, Comments' own write-service does NOT call `authorize()` internally
 * (`write-service.ts`'s file header: "Routes call authorize() first ... then this service, never
 * the repo directly") — so `tool-registrations.ts`'s handlers call `authorize()` explicitly,
 * mirroring the host admin routes for moderate, moderation-queue and get-settings byte for
 * byte, rather than relying on a self-enforcing domain function the way Forms/Identity do. See that
 * file's Comments section header for the full disclosure.
 *
 * Architectural role:
 * `comments` domain declaration. Imports only the constants its own domain already enforces
 * (`settings.ts`'s validation ceilings), so the published JSON Schemas cannot drift from the
 * validators. Performs no I/O and no enforcement itself.
 */

import { arg, defineTool, type AgentToolDefinition } from "@jini-ai/core";
import { MAX_DEPTH_CEILING, MAX_PER_IP_PER_HOUR_CEILING } from "./settings-limits.js";
import { COMMENT_STATUSES } from "./types.js";

/** A comment's id, as returned by the moderation queue read's `items[].id`. */
const COMMENT_ID_SCHEMA = arg.string({
  description: "The comment's id. Find it in items[].id from {{read:comment_moderation_queue}}.",
}, { minLength: 1 });

/** `expectedVersion` — every moderation-action tool takes this for optimistic concurrency (mirrors `CommentRecord.version`). */
const EXPECTED_VERSION_SCHEMA = arg.number({
  description: "The current comment version from the queue or the single comment read.",
}, { integer: true, minimum: 0 });

/** Optional moderator note shared by every moderation-action tool. */
const NOTE_SCHEMA = {
  type: ["string", "null"],
  description: "Optional moderator note recorded in the append-only moderation log. Omit or pass null for none.",
} as const;

/** The input shape shared by `approve`/`mark_spam`/`trash`/`restore` — exactly `{commentId, expectedVersion, note?}`. */
const MODERATION_ACTION_INPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["commentId", "expectedVersion"],
  properties: {
    commentId: COMMENT_ID_SCHEMA,
    expectedVersion: EXPECTED_VERSION_SCHEMA,
    note: NOTE_SCHEMA,
  },
} as const;

export const COMMENT_MODERATION_TOOL = "comments_moderate_comment";
export const COMMENT_MODERATION_ACTIONS = ["approve", "mark_spam", "restore"] as const;

/** The original ids retain their fixed actions for callers supplying the old input. */
export const commentModerationCoverage = {
  comments_approve_comment: { tool: COMMENT_MODERATION_TOOL, args: { action: "approve" } },
  comments_mark_comment_spam: { tool: COMMENT_MODERATION_TOOL, args: { action: "mark_spam" } },
  comments_restore_comment: { tool: COMMENT_MODERATION_TOOL, args: { action: "restore" } },
} as const;

/** The input shape of the one no-argument read tool. */
const NO_INPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [],
  properties: {},
} as const;

const MUTATES_DURABLE_STATE = 'mutates-durable-state' as const;

/** Comments' fixed agent-tool catalog. */
export const commentsAgentToolCatalog: AgentToolDefinition[] = [
  defineTool({
    name: 'comments_get_provider', purpose: "Read which service handles comments on the site.",
    description: [
      "Read which service handles comments on the site.",
      "Use when: You want to check whether public comments are enabled and ready.",
      "Don't use when: You need approval rules or posting limits. Use comments_get_settings.",
      "Arguments: No arguments are required.",
      "Returns: The active provider, readiness, saved revision, and pending comment count.",
      "Side effects: Reads the provider without changing the site.",
      "Fails when: You lack permission to configure comments or the provider details are unavailable.",
    ].join("\n"),
    inputExample: {},
    sideEffects: 'none', authorization: { permission: 'comments.configure' }, inputSchema: NO_INPUT_SCHEMA,
  }),
  defineTool({
    name: 'comments_set_provider', purpose: "Choose the service that handles public comments on the site.",
    description: [
      "Choose the service that handles public comments on the site.",
      "Use when: You want to enable built-in comments or stop accepting public comments.",
      "Don't use when: You want to change moderation rules. Use comments_update_settings.",
      "Arguments: Read the current revision with comments_get_provider and pass it with your choice.",
      "Returns: An approval request or the outcome of the provider change.",
      "Side effects: Changes the provider after human confirmation. Stored comments and their history are preserved.",
      "Fails when: Confirmation is denied, the revision changed, or you lack permission to configure comments.",
    ].join("\n"),
    inputExample: {"providerId": "built-in", "expectedRevision": 1},
    sideEffects: MUTATES_DURABLE_STATE, authorization: { permission: 'comments.configure' },
    inputSchema: { type: 'object', additionalProperties: false, required: ['providerId', 'expectedRevision'], properties: {
      providerId: { type: ['string', 'null'], enum: ['built-in', null], description: 'Use built-in for site comments or null to disable public comments.' },
      expectedRevision: arg.number({ description: 'Current revision from comments_get_provider.' }, { integer: true, minimum: 0 }),
    } },
  }),
  defineTool({
    name: "comments_get_comment",
    inputExample: {"commentId": "example-comment"},
    purpose: "Read one comment by id, including its text, status, and version.",
    description: [
      "Read one comment by id, including its text, status, and version.",
      "Use when: You know the comment id and need its details before deciding what to do.",
      "Don't use when: You need to browse comments or find an id. Use comments_list_moderation_queue.",
      "Arguments: Use the id from the moderation queue.",
      "Returns: The comment and its current version. Pass that version back when moderating it.",
      "Side effects: Reads the comment without changing it.",
      "Fails when: The comment is missing or you lack permission to read comments.",
    ].join("\n"),
    sideEffects: "none", authorization: { permission: "comments.read" },
    inputSchema: { type: "object", additionalProperties: false, required: ["commentId"], properties: { commentId: COMMENT_ID_SCHEMA } },
  }),
  defineTool({
    name: "comments_list_moderation_queue",
    inputExample: {"status": "pending"},
    purpose: "List comments by moderation status.",
    description: [
      "List comments by moderation status.",
      "Use when: You want to review pending, approved, spam, or trashed comments.",
      "Don't use when: You already have a comment id and only need that comment. Use comments_get_comment.",
      "Arguments: The first page defaults to pending comments. Pass nextCursor to fetch the next page with the same filter.",
      "Returns: Comments with their ids and versions, plus nextCursor when another page is available.",
      "Side effects: Reads the queue without updating any comments.",
      "Fails when: The status or page cursor is invalid, or you lack permission to read comments.",
    ].join("\n"),
    sideEffects: "none",
    authorization: { permission: "comments.read" },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: [],
      properties: {
        status: {
          type: "string",
          enum: [...COMMENT_STATUSES],
          description: "Filter by moderation status. Defaults to 'pending' if omitted.",
        },
        limit: { type: "integer", minimum: 1, maximum: 100, clamp: true, description: "Max rows to return (1-100). Defaults to 20." },
        cursor: { type: "string", description: "Opaque keyset cursor from a previous call's nextCursor. Omit for the first page." },
      },
    },
  }),
  defineTool({
    name: "comments_get_settings",
    inputExample: {},
    purpose: "Read the site settings for comment moderation and posting limits.",
    description: [
      "Read the site settings for comment moderation and posting limits.",
      "Use when: You need to check whether approval is required or how posting is limited.",
      "Don't use when: You need to identify the active comments provider. Use comments_get_provider.",
      "Arguments: No arguments are required.",
      "Returns: The settings for enabling comments, manual review, reply depth, closing dates, spam scores, and hourly limits.",
      "Side effects: Reads settings without changing them.",
      "Fails when: You lack permission to configure comments or the settings cannot be read.",
    ].join("\n"),
    sideEffects: "none",
    authorization: { permission: "comments.configure" },
    inputSchema: NO_INPUT_SCHEMA,
  }),
  defineTool({
    name: "comments_update_settings",
    inputExample: {"requireModeration": true},
    purpose: "Change the rules for accepting and moderating comments.",
    description: [
      "Change the rules for accepting and moderating comments.",
      "Use when: You want to adjust approval, reply depth, closing dates, spam scores, or hourly limits.",
      "Don't use when: You intend to replace or disable the comments service. Use comments_set_provider.",
      "Arguments: Supply one or more settings. Use comments_get_settings to see current values.",
      "Returns: The outcome of saving the supplied settings.",
      "Side effects: Updates the supplied comment rules and preserves settings you omit.",
      "Fails when: No setting is supplied, a value is invalid, or you lack permission to configure comments.",
    ].join("\n"),
    sideEffects: MUTATES_DURABLE_STATE,
    authorization: { permission: "comments.configure" },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: [],
      properties: {
        enabled: { type: "boolean", description: "Master on/off switch for accepting new comments." },
        requireModeration: { type: "boolean", description: "Whether new comments start 'pending' (true) or 'approved' (false)." },
        maxDepth: { type: "integer", minimum: 0, maximum: MAX_DEPTH_CEILING, description: `Max threading depth (0-${MAX_DEPTH_CEILING}).` },
        closeAfterDays: {
          type: ["integer", "null"],
          minimum: 0,
          description: "Close submissions on entries older than N days. null means never closes.",
        },
        spamAutoRejectScore: { type: "number", minimum: 0, maximum: 1, description: "Score threshold in [0,1] above which ingress auto-classifies a submission as spam." },
        maxPerIpPerHour: {
          type: "integer",
          minimum: 1,
          maximum: MAX_PER_IP_PER_HOUR_CEILING,
          description: `Max submissions per IP-hash per rolling hour (1-${MAX_PER_IP_PER_HOUR_CEILING}).`,
        },
      },
    },
  }),
  defineTool({
    name: COMMENT_MODERATION_TOOL,
    purpose: "Approve, mark as spam, or restore a comment.",
    description: [
      "Approve, mark as spam, or restore a comment.",
      "Use when: You want visitors to see a comment, hide it as spam, or undo a spam or trash decision.",
      "Don't use when: You want to move a comment to the trash. Use comments_trash_comment, which requires delete permission.",
      "Arguments: Get the comment id and version from comments_get_comment or the moderation queue. Use approve to allow a comment, mark_spam to hide it as spam, or restore to make a spam or trashed comment public again.",
      "Returns: The id and new status in moderated.",
      "Side effects: Changes whether the comment is public and records your moderation decision.",
      "Fails when: The action is invalid, the comment is missing, the version is stale, or you lack moderation permission.",
    ].join("\n"),
    metadata: {
      title: "Moderate a site comment",
      approval: { class: "edit", confirmation: "direct" },
      actionVariants: { inputKey: "action", values: COMMENT_MODERATION_ACTIONS },
      search: {
        aliases: Object.keys(commentModerationCoverage),
        keywords: "comment moderate approve accept allow publish spam junk hide restore recover undelete",
        queries: [
          "Approve the pending comment so visitors can see it.",
          "Mark this comment as spam and hide it.",
          "Restore this comment from the trash.",
        ],
      },
    },
    inputSchema: {
      ...MODERATION_ACTION_INPUT_SCHEMA,
      required: [...MODERATION_ACTION_INPUT_SCHEMA.required, "action"],
      properties: {
        ...MODERATION_ACTION_INPUT_SCHEMA.properties,
        action: arg.enum({
          description: "approve makes the comment visible, mark_spam hides it as spam, and restore makes a spam or trashed comment visible again.",
          values: COMMENT_MODERATION_ACTIONS,
        }),
      },
    },
    inputExample: { commentId: "example-comment", expectedVersion: 1, action: "approve" },
    sideEffects: MUTATES_DURABLE_STATE,
    authorization: { permission: "comments.moderate" },
  }),
  defineTool({
    name: "comments_approve_comment",
    inputExample: {"commentId": "example-comment", "expectedVersion": 1},
    purpose: "Approve a comment and make it visible to visitors.",
    description: [
      "Approve a comment and make it visible to visitors.",
      "Use when: A pending comment is ready to publish, or a hidden comment should be explicitly approved.",
      "Don't use when: You intend to mark a comment as junk. Use comments_mark_comment_spam.",
      "Arguments: Get the comment id and current version from comments_get_comment or the moderation queue.",
      "Returns: The result of the moderation change.",
      "Side effects: Makes the comment public and records the moderation action.",
      "Fails when: The comment is missing, the version is stale, or you lack moderation permission.",
    ].join("\n"),
    sideEffects: MUTATES_DURABLE_STATE,
    authorization: { permission: "comments.moderate" },
    inputSchema: MODERATION_ACTION_INPUT_SCHEMA,
  }),
  defineTool({
    name: "comments_mark_comment_spam",
    inputExample: {"commentId": "example-comment", "expectedVersion": 1},
    purpose: "Mark a comment as spam and hide it from visitors.",
    description: [
      "Mark a comment as spam and hide it from visitors.",
      "Use when: A comment is junk and should be classified as spam.",
      "Don't use when: You want to move it to the trash without labeling it as spam. Use comments_trash_comment.",
      "Arguments: Get the comment id and current version from comments_get_comment or the moderation queue.",
      "Returns: The result of the moderation change.",
      "Side effects: Hides the comment from public view and records the spam decision.",
      "Fails when: The comment is missing, the version is stale, or you lack moderation permission.",
    ].join("\n"),
    sideEffects: MUTATES_DURABLE_STATE,
    authorization: { permission: "comments.moderate" },
    inputSchema: MODERATION_ACTION_INPUT_SCHEMA,
  }),
  defineTool({
    name: "comments_trash_comment",
    inputExample: {"commentId": "example-comment", "expectedVersion": 1},
    purpose: "Move a comment to the trash and hide it from visitors.",
    description: [
      "Move a comment to the trash and hide it from visitors.",
      "Use when: You want to remove a comment from view while keeping it recoverable.",
      "Don't use when: You need permanent removal with human confirmation. Use comments_purge_comment if available, or direct the user to the Trash screen.",
      "Arguments: Get the comment id and current version from comments_get_comment or the moderation queue.",
      "Returns: The result of moving the comment to the trash.",
      "Side effects: Hides the comment. It can be recovered with comments_restore_comment.",
      "Fails when: The comment is missing, the version is stale, or you lack permission to trash it.",
    ].join("\n"),
    sideEffects: MUTATES_DURABLE_STATE,
    authorization: { permission: "comments.delete" },
    inputSchema: MODERATION_ACTION_INPUT_SCHEMA,
  }),
  defineTool({
    name: "comments_restore_comment",
    inputExample: {"commentId": "example-comment", "expectedVersion": 1},
    purpose: "Restore a trashed or spam comment and make it visible to visitors.",
    description: [
      "Restore a trashed or spam comment and make it visible to visitors.",
      "Use when: You want to undo a trash or spam decision.",
      "Don't use when: You want to approve a pending comment for the first time. Use comments_approve_comment.",
      "Arguments: Get the comment id and current version from comments_get_comment or the moderation queue.",
      "Returns: The result of the moderation change.",
      "Side effects: Returns the comment to approved and makes it visible to visitors.",
      "Fails when: The comment is missing, the version is stale, or you lack moderation permission.",
    ].join("\n"),
    sideEffects: MUTATES_DURABLE_STATE,
    authorization: { permission: "comments.moderate" },
    inputSchema: MODERATION_ACTION_INPUT_SCHEMA,
  }),
];
