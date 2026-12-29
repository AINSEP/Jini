import type { AgentToolDefinition as SharedAgentToolDefinition } from "@jini-ai/core";
/**
 * @file Newsletter composition, list and subscription catalog.
 * Delivery tools live in delivery/tool-registrations.ts. Mass sends, scheduling and resume require
 * browser-only approval; opt-in resends and owner test sends run directly.
 */
import { PREHEADER_MAX, SUBJECT_MAX, SUBJECT_MIN } from "./campaign-write-service.js";

import { IMPORT_BATCH_MAX } from "./subscriptions.js";

const MUTATES_DURABLE_STATE = "mutates-durable-state" as const;
/** Subscription tools send double-opt-in links. Pause and unsubscribe narrow delivery.
 * Shared editorial bounds come from the validators so published schemas cannot drift from them.
 * The catalog declares permissions but performs no authorization; registration handlers must
 * check them explicitly because Newsletter domain services do not authorize themselves. */

export type AgentToolSideEffect = "none" | typeof MUTATES_DURABLE_STATE | "mints-token";

/**
 * JSON Schema for this tool's `input`, published to the model via `ToolDescriptor.inputSchema`
 * (`assistant/tool-registrations.ts`, which refuses to wire any tool lacking one).
 */
export type AgentToolDefinition = SharedAgentToolDefinition & { sideEffects: AgentToolSideEffect };

const EXAMPLE_CAMPAIGN_ID = "example-campaign";
const EXAMPLE_LIST_ID = "example-list";

const CAMPAIGN_ID_SCHEMA = {
  type: "string",
  minLength: 1,
  description: "The campaign's id. Get it from newsletter_create_campaign's result or {{read:newsletter_campaign}}.",
} as const;

const LIST_ID_SCHEMA = {
  type: "string",
  minLength: 1,
  description: "A newsletter list's id. Get it from newsletter_create_list's result or {{read:newsletter_list}}.",
} as const;

/** Campaign editorial fields shared by `create`/`update` — every field but `listId` maps 1:1 onto `CampaignRecord`. */
const CAMPAIGN_FIELDS_PROPERTIES = {
  subject: {
    type: "string",
    minLength: SUBJECT_MIN,
    maxLength: SUBJECT_MAX,
    description: `Email subject line (${SUBJECT_MIN}-${SUBJECT_MAX} characters).`,
  },
  preheader: {
    type: ["string", "null"],
    maxLength: PREHEADER_MAX,
    description: `Optional inbox-preview text (max ${PREHEADER_MAX} characters). Omit or pass null for none.`,
  },
  fromName: { type: "string", minLength: 1, description: "Envelope From display name." },
  fromEmail: { type: "string", minLength: 1, description: "Envelope From address." },
  replyTo: { type: "string", minLength: 1, description: "Reply-To address." },
  listId: LIST_ID_SCHEMA,
} as const;

/** Newsletter's fixed agent-tool catalog. */
export const newsletterAgentToolCatalog: AgentToolDefinition[] = [
  // --- Read tools ---
  {
    name: "newsletter_list_campaigns",
    purpose: "List the workspace's newsletter campaigns, optionally filtered by status.",
    description: `List the workspace's newsletter campaigns, optionally filtered by status.
Use when: You need to browse existing campaigns, filter them by lifecycle status, or find a campaignId before reading, editing, canceling, or pausing it.
Don't use when: You already have a campaignId and want that one campaign's details — use newsletter_get_campaign instead; or you want per-recipient delivery rows — use newsletter_list_send_log instead.
Arguments: Optional limit (1-100, default 100), optional cursor from a previous call's nextCursor, and optional status (draft, scheduled, sending, sent, paused, canceled, failed).
Returns: { campaigns, nextCursor, more? } where each campaign includes id, status, subject, preheader, fromName, fromEmail, replyTo, listId, scheduledAt, counters, version, createdAt, and updatedAt.
Side effects: None; read-only.
Fails when: The caller lacks admin.newsletter.read (NEWSLETTER_FORBIDDEN), or input/limit/cursor fails validation (ToolInputError).
Keywords: email campaigns, newsletters, drafts. Examples: "Show me our draft newsletters." / "What email campaigns have we sent or scheduled?"`,
    sideEffects: "none",
    authorization: { permission: "admin.newsletter.read" },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: [],
      properties: {
        limit: { type: "integer", minimum: 1, maximum: 100, clamp: true, description: "Maximum campaigns to scan per page." },
        cursor: { type: "string", description: "nextCursor from the previous call. Omit for the first page." },
        status: {
          type: "string",
          enum: ["draft", "scheduled", "sending", "sent", "paused", "canceled", "failed"],
          description: "Filter to campaigns in exactly this status. Omit to list every status.",
        },
      },
    },
  },
  {
    name: "newsletter_get_campaign",
    inputExample: { campaignId: EXAMPLE_CAMPAIGN_ID },
    purpose: "Fetch full details and delivery counters for one newsletter campaign.",
    description: `Fetch full details and delivery counters for one newsletter campaign by id.
Use when: You already have a campaignId and need its current status, editorial fields, scheduledAt, version, or delivery counters.
Don't use when: You do not know the campaignId yet — use newsletter_list_campaigns instead; or you need per-recipient delivery records — use newsletter_list_send_log instead.
Arguments: Required campaignId; obtain it from newsletter_list_campaigns or newsletter_create_campaign.
Returns: { campaign } with id, status, subject, preheader, fromName, fromEmail, replyTo, listId, scheduledAt, counters, version, createdAt, and updatedAt.
Side effects: None; read-only.
Fails when: The caller lacks admin.newsletter.read (NEWSLETTER_FORBIDDEN), the campaign does not exist in this workspace (NEWSLETTER_CAMPAIGN_NOT_FOUND), or campaignId is missing or invalid (ToolInputError).
Keywords: campaign details, newsletter status, delivery count. Examples: "Pull up the details for this newsletter campaign." / "How many emails has this campaign delivered so far?"`,
    sideEffects: "none",
    authorization: { permission: "admin.newsletter.read" },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["campaignId"],
      properties: { campaignId: CAMPAIGN_ID_SCHEMA },
    },
  },
  {
    name: "newsletter_list_lists",
    purpose: "List all subscriber mailing lists in the workspace.",
    description: `List all subscriber mailing lists in the workspace.
Use when: You need to see existing subscriber lists or find a listId before creating a campaign, listing or adding subscriptions, or archiving a list.
Don't use when: You want the individual subscribers on a list — use newsletter_list_subscriptions instead; or you want to create a new list — use newsletter_create_list instead.
Arguments: Takes no required arguments (pass an empty object {}).
Returns: { lists } where each list has id, name, slug, isDefault, and status.
Side effects: None; read-only.
Fails when: The caller lacks admin.newsletter.read (NEWSLETTER_FORBIDDEN), or input is not an object (ToolInputError).
Keywords: mailing lists, subscriber lists, audience segments. Examples: "What subscriber lists do we have?" / "Show me all our mailing lists."`,
    sideEffects: "none",
    authorization: { permission: "admin.newsletter.read" },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: [],
      properties: {},
    },
  },
  {
    name: "newsletter_list_subscriptions",
    inputExample: { listId: EXAMPLE_LIST_ID },
    purpose: "List the subscriptions belonging to one newsletter list.",
    description: `List the subscriptions belonging to one newsletter list.
Use when: You want to see subscription records and status on a specific list, or look up a subscriptionId before removing a subscription or resending its confirmation email.
Don't use when: You need to find a listId first — use newsletter_list_lists instead; or you want per-recipient delivery outcomes for a sent campaign — use newsletter_list_send_log instead.
Arguments: Required listId (from newsletter_list_lists or newsletter_create_list), optional limit (1-100, default 100), and optional cursor from a previous call's nextCursor.
Returns: { subscriptions, nextCursor, more? } where each subscription has id, listId, subscriberId, status, source, subscribedAt, and unsubscribedAt.
Side effects: None; read-only.
Fails when: The caller lacks admin.newsletter.subscriber.read (NEWSLETTER_FORBIDDEN), or listId/limit/cursor is invalid (ToolInputError).
Keywords: list subscribers, mailing list members, signups. Examples: "Who is subscribed to this mailing list?" / "Show me everyone signed up for our newsletter list."`,
    sideEffects: "none",
    authorization: { permission: "admin.newsletter.subscriber.read" },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["listId"],
      properties: { listId: LIST_ID_SCHEMA,
        limit: { type: "integer", minimum: 1, maximum: 100, clamp: true, description: "Maximum subscriptions per page." },
        cursor: { type: "string", description: "nextCursor from the previous call. Omit for the first page." } },
    },
  },
  {
    name: "newsletter_list_send_log",
    inputExample: { campaignId: EXAMPLE_CAMPAIGN_ID },
    purpose: "List per-recipient delivery log rows for one newsletter campaign.",
    description: `List per-recipient delivery log rows for one newsletter campaign.
Use when: You need to inspect recorded recipient send statuses, attempt counts, or recorded errors.
Don't use when: You only need summary counters for a campaign — use newsletter_get_campaign instead; or you want list membership — use newsletter_list_subscriptions instead.
Arguments: Required campaignId (from newsletter_list_campaigns), optional limit (1-100, default 100), and optional cursor from a previous call's nextCursor (stop when nextCursor is null).
Returns: { sends, nextCursor, more?, truncated } where each send row includes id, subscriberId, recipientEmail, status, attempts, providerMessageId, lastError, nextAttemptAt, and updatedAt.
Side effects: None; read-only (returns recipient email addresses).
Fails when: The caller lacks admin.newsletter.subscriber.read (NEWSLETTER_FORBIDDEN), the campaign does not exist (NEWSLETTER_CAMPAIGN_NOT_FOUND), or campaignId/limit/cursor is invalid (ToolInputError).
Keywords: delivery log, sent emails, recipient history. Examples: "Did everyone actually receive this newsletter?" / "Show me who didn't get this campaign and why."`,
    sideEffects: "none",
    authorization: { permission: "admin.newsletter.subscriber.read" },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["campaignId"],
      properties: { campaignId: CAMPAIGN_ID_SCHEMA,
        limit: { type: "integer", minimum: 1, maximum: 100, clamp: true, description: "Maximum send rows per page." },
        cursor: { type: "string", description: "nextCursor from the previous call. Omit for the first page." } },
    },
  },

  // --- Write tools: draft campaign composition (never touches status) ---
  {
    name: "newsletter_create_campaign",
    inputExample: { subject: "The monthly garden update", fromName: "Garden Club", fromEmail: "news@example.test", replyTo: "editors@example.test", listId: EXAMPLE_LIST_ID },
    purpose: "Create a new newsletter campaign in draft status.",
    description: `Create a new newsletter campaign in draft status without sending any email.
Use when: You want to start a new newsletter draft targeting an active subscriber list before editing, testing, scheduling, or sending it.
Don't use when: You want to edit an existing draft — use newsletter_update_campaign instead; or you want to send or schedule a campaign — use newsletter_send_test, newsletter_send_campaign, or newsletter_schedule_campaign instead.
Arguments: Required subject (1-998 chars), fromName, fromEmail, replyTo, and listId (obtain from newsletter_list_lists or newsletter_create_list); optional preheader (max 300 chars, or null).
Returns: { campaign } containing the new draft campaign record with its id, status ("draft"), version, and counters.
Side effects: Writes a new draft campaign row and its initial revision in durable storage; sends no email.
Fails when: The caller lacks admin.newsletter.campaign.compose (NEWSLETTER_FORBIDDEN), listId does not exist (NEWSLETTER_LIST_NOT_FOUND), the list is archived or editorial fields exceed length bounds (NEWSLETTER_VALIDATION_FAILED), or required string fields are missing (ToolInputError).
Keywords: draft newsletter, create email campaign, new announcement. Examples: "Draft a new email newsletter for our club." / "Start a newsletter campaign without sending it yet."`,
    sideEffects: MUTATES_DURABLE_STATE,
    authorization: { permission: "admin.newsletter.campaign.compose" },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["subject", "fromName", "fromEmail", "replyTo", "listId"],
      properties: CAMPAIGN_FIELDS_PROPERTIES,
    },
  },
  {
    name: "newsletter_update_campaign",
    inputExample: { campaignId: EXAMPLE_CAMPAIGN_ID, subject: "The spring garden update" },
    purpose: "Update editorial fields on an existing draft newsletter campaign.",
    description: `Update editorial fields on an existing draft newsletter campaign.
Use when: You need to change the subject, preheader, sender details, or target listId of a campaign that is still in draft status.
Don't use when: You want to start a new campaign — use newsletter_create_campaign instead; or you want to cancel or pause a campaign — use newsletter_cancel_campaign or newsletter_pause_campaign instead.
Arguments: Required campaignId (from newsletter_list_campaigns or newsletter_create_campaign), plus any subset of subject, preheader (string or null), fromName, fromEmail, replyTo, and listId; omitted fields keep their existing values.
Returns: { campaign } with the updated draft campaign fields and incremented version.
Side effects: Updates the campaign row and appends a new revision in durable storage; never changes campaign status or sends email.
Fails when: The caller lacks admin.newsletter.campaign.compose (NEWSLETTER_FORBIDDEN), the campaign does not exist (NEWSLETTER_CAMPAIGN_NOT_FOUND), the campaign is no longer in draft status (NEWSLETTER_CAMPAIGN_NOT_EDITABLE), listId does not exist (NEWSLETTER_LIST_NOT_FOUND), the list is archived or field lengths are invalid (NEWSLETTER_VALIDATION_FAILED), or campaignId is invalid (ToolInputError).
Keywords: edit newsletter, update draft campaign, change subject. Examples: "Change the subject line on this draft newsletter." / "Switch which mailing list this draft campaign goes to."`,
    sideEffects: MUTATES_DURABLE_STATE,
    authorization: { permission: "admin.newsletter.campaign.compose" },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["campaignId"],
      properties: { campaignId: CAMPAIGN_ID_SCHEMA, ...CAMPAIGN_FIELDS_PROPERTIES },
    },
  },
  {
    name: "newsletter_cancel_campaign",
    inputExample: { campaignId: EXAMPLE_CAMPAIGN_ID },
    purpose: "Cancel a draft or scheduled newsletter campaign so it will not send.",
    description: `Cancel a draft or scheduled newsletter campaign, permanently removing it from the send pipeline.
Use when: You want to stop a draft or scheduled campaign before delivery starts.
Don't use when: The campaign is already actively sending — use newsletter_pause_campaign instead; or you only want to edit a draft — use newsletter_update_campaign instead.
Arguments: Required campaignId; obtain it from newsletter_list_campaigns or newsletter_get_campaign.
Returns: { campaign } with status set to "canceled".
Side effects: Transitions the campaign status to "canceled" and appends a revision in durable storage; never sends email.
Fails when: The caller lacks admin.newsletter.campaign.compose (NEWSLETTER_FORBIDDEN), the campaign does not exist (NEWSLETTER_CAMPAIGN_NOT_FOUND), the campaign status cannot transition to canceled such as sending or sent (NEWSLETTER_CAMPAIGN_NOT_EDITABLE), or campaignId is invalid (ToolInputError).
Keywords: cancel newsletter, stop scheduled campaign, abort email. Examples: "Cancel this scheduled newsletter before it goes out." / "Pull the plug on this draft email campaign."`,
    sideEffects: MUTATES_DURABLE_STATE,
    authorization: { permission: "admin.newsletter.campaign.compose" },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["campaignId"],
      properties: { campaignId: CAMPAIGN_ID_SCHEMA },
    },
  },
  {
    name: "newsletter_pause_campaign",
    inputExample: { campaignId: EXAMPLE_CAMPAIGN_ID },
    purpose: "Pause an actively sending newsletter campaign to halt remaining deliveries.",
    description: `Pause an actively sending newsletter campaign to halt remaining deliveries without a confirmation card.
Use when: A campaign is currently sending and you need to stop outbound mail to remaining recipients immediately.
Don't use when: The campaign is still draft or scheduled — use newsletter_cancel_campaign instead; or you want to restart a paused campaign — use newsletter_resume_campaign instead.
Arguments: Required campaignId; obtain it from newsletter_list_campaigns or newsletter_get_campaign.
Returns: { campaign } with status set to "paused".
Side effects: Transitions the campaign status to "paused" in durable storage and stops further batches (an in-flight recipient may finish); never sends new mail.
Fails when: The caller lacks admin.newsletter.campaign.send (NEWSLETTER_FORBIDDEN), the campaign does not exist (NEWSLETTER_CAMPAIGN_NOT_FOUND), the campaign is not currently in sending status (NEWSLETTER_CAMPAIGN_NOT_EDITABLE), or campaignId is invalid (ToolInputError).
Keywords: pause newsletter, halt sending, stop email blast. Examples: "Pause this newsletter that is currently sending." / "Stop the rest of the emails on this campaign right now."`,
    sideEffects: MUTATES_DURABLE_STATE,
    authorization: { permission: "admin.newsletter.campaign.send" },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["campaignId"],
      properties: { campaignId: CAMPAIGN_ID_SCHEMA },
    },
  },

  // --- Write tools: lists ---
  {
    name: "newsletter_create_list",
    inputExample: { name: "Garden Club Updates", slug: "garden-club" },
    purpose: "Create a new active subscriber mailing list with a unique slug.",
    description: `Create a new active subscriber mailing list with a unique workspace slug.
Use when: You need a new mailing list for a distinct audience or topic before creating campaigns or adding subscriptions.
Don't use when: You want to inspect existing lists — use newsletter_list_lists instead; or you want to retire an existing list — use newsletter_archive_list instead.
Arguments: Required non-empty name and workspace-unique slug.
Returns: { list } containing id, name, slug, isDefault (always false), and status ("active").
Side effects: Writes a new active non-default list row in durable storage; sends no email.
Fails when: The caller lacks admin.newsletter.list.manage (NEWSLETTER_FORBIDDEN), name or slug is blank (NEWSLETTER_VALIDATION_FAILED), a list with that slug already exists in the workspace (NEWSLETTER_CONFLICT), or required string fields are missing (ToolInputError).
Keywords: create mailing list, new subscriber list, audience group. Examples: "Create a new mailing list for club updates." / "Set up a fresh newsletter list with its own slug."`,
    sideEffects: MUTATES_DURABLE_STATE,
    authorization: { permission: "admin.newsletter.list.manage" },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["name", "slug"],
      properties: {
        name: { type: "string", minLength: 1, description: "Human-readable list name." },
        slug: { type: "string", minLength: 1, description: "Unique-per-workspace slug." },
      },
    },
  },
  {
    name: "newsletter_archive_list",
    inputExample: { listId: EXAMPLE_LIST_ID },
    purpose: "Archive a non-default subscriber mailing list.",
    description: `Archive a non-default subscriber list so it cannot be chosen for new campaign drafts or subscriptions.
Use when: You want to retire an unused subscriber list while keeping historical campaign records intact.
Don't use when: You want to remove a single person from a list — use newsletter_remove_subscription instead; or you want to see which list is the default — use newsletter_list_lists instead.
Arguments: Required listId; obtain it from newsletter_list_lists or newsletter_create_list.
Returns: { list } with status set to "archived".
Side effects: Marks the list's status as "archived" in durable storage; does not delete campaigns or email subscribers.
Fails when: The caller lacks admin.newsletter.list.manage (NEWSLETTER_FORBIDDEN), the list does not exist (NEWSLETTER_LIST_NOT_FOUND), the list is the workspace's default list (NEWSLETTER_DEFAULT_LIST_PROTECTED), or listId is missing or invalid (ToolInputError).
Keywords: archive mailing list, retire list, disable subscriber list. Examples: "Archive this old subscriber list we no longer use." / "Retire this unused mailing list."`,
    sideEffects: MUTATES_DURABLE_STATE,
    authorization: { permission: "admin.newsletter.list.manage" },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["listId"],
      properties: { listId: LIST_ID_SCHEMA },
    },
  },

  // --- Write tools: subscriptions ---
  {
    name: "newsletter_create_subscription",
    inputExample: { listId: EXAMPLE_LIST_ID, subscriberId: "example-member" },
    purpose: "Add an existing member to a list and send a double-opt-in confirmation email.",
    description: `Add a member to a subscriber list or reuse their existing subscription and request confirmation by email.
Use when: You want to subscribe one existing Members principal to an active newsletter list so they can confirm opt-in by email.
Don't use when: The subscription already exists and you only need to resend the confirmation link — use newsletter_resend_confirmation instead; or you want to remove someone from a list — use newsletter_remove_subscription instead.
Arguments: Required listId (from newsletter_list_lists) and subscriberId (an existing Members subscriber id); optional source ("admin", "import", or "api", defaults to "admin").
Returns: { subscription } with id, listId, subscriberId, status, source, subscribedAt, and unsubscribedAt. New subscriptions have status "pending". If the mail provider refused the confirmation, also delivered: false, refusal and note.
Side effects: Creates a pending subscription or reuses an existing subscription, issues a confirmation token, and attempts to email the double-opt-in link; never sends marketing content or marks the subscriber confirmed.
Fails when: The caller lacks admin.newsletter.subscriber.manage (NEWSLETTER_FORBIDDEN), listId does not exist (NEWSLETTER_LIST_NOT_FOUND), the list is archived (NEWSLETTER_VALIDATION_FAILED), subscriberId is not an existing member (NEWSLETTER_SUBSCRIBER_NOT_FOUND), or required string fields are missing (ToolInputError).
Keywords: add subscriber, subscribe member, opt-in signup. Examples: "Add this member to our newsletter list." / "Sign up an existing member for this mailing list."`,
    sideEffects: MUTATES_DURABLE_STATE,
    authorization: { permission: "admin.newsletter.subscriber.manage" },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["listId", "subscriberId"],
      properties: {
        listId: LIST_ID_SCHEMA,
        subscriberId: { type: "string", minLength: 1, description: "An existing Members subscriber's id." },
        source: { type: "string", enum: ["admin", "import", "api"], description: "Provenance tag for audit/consent purposes. Defaults to 'admin'." },
      },
    },
  },
  {
    name: "newsletter_import_subscriptions",
    inputExample: { listId: EXAMPLE_LIST_ID, subscriberIds: ["member-one", "member-two"] },
    purpose: "Add existing members to a newsletter list and send opt-in confirmation emails after approval.",
    description: `Import existing members into an active newsletter list after the user approves the batch.
Use when: Adding several existing members to one list with double opt-in.
Don't use when: You need to add one member or send a newsletter campaign.
Arguments: listId and a batch of distinct subscriberIds from the member directory, within the limits in the input schema.
Returns: created subscriptions, failed rows by index, and any confirmation messages the mail provider refused.
Side effects: Saves subscriptions using the individual subscription workflow and sends opt-in email. No marketing email is sent and new subscriptions remain pending until the recipient confirms.
Fails when: The caller lacks subscriber management permission, the input is invalid, or the user has not approved the import.`,
    sideEffects: MUTATES_DURABLE_STATE,
    authorization: { permission: "admin.newsletter.subscriber.manage" },
    inputSchema: {
      type: "object", additionalProperties: false, required: ["listId", "subscriberIds"],
      properties: {
        listId: LIST_ID_SCHEMA,
        subscriberIds: { type: "array", minItems: 1, maxItems: IMPORT_BATCH_MAX, uniqueItems: true, items: { type: "string", minLength: 1 } },
      },
    },
  },
  {
    name: "newsletter_remove_subscription",
    inputExample: { listId: EXAMPLE_LIST_ID, subscriptionId: "example-subscription" },
    purpose: "Unsubscribe an existing subscription from a newsletter list.",
    description: `Unsubscribe an existing subscription from a newsletter list by its subscription id.
Use when: An admin needs to remove one subscriber from a specific list; safe to retry because removing an already-unsubscribed record succeeds as a no-op.
Don't use when: You want to retire the entire list — use newsletter_archive_list instead; or you need to look up subscriptionId first — use newsletter_list_subscriptions instead.
Arguments: Required listId (from newsletter_list_lists) and subscriptionId (from newsletter_list_subscriptions or newsletter_create_subscription).
Returns: { subscription } with status set to "unsubscribed" and unsubscribedAt populated.
Side effects: Flips the subscription status to "unsubscribed" in durable storage and revokes member consent when a consent capability is bound; never re-adds a subscriber or sends email.
Fails when: The caller lacks admin.newsletter.subscriber.manage (NEWSLETTER_FORBIDDEN), the subscription does not exist or does not belong to listId (NEWSLETTER_SUBSCRIPTION_NOT_FOUND), or required string fields are missing (ToolInputError).
Keywords: unsubscribe member, remove subscriber, opt out. Examples: "Unsubscribe this person from the mailing list." / "Take this subscriber off our newsletter list."`,
    sideEffects: MUTATES_DURABLE_STATE,
    authorization: { permission: "admin.newsletter.subscriber.manage" },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["listId", "subscriptionId"],
      properties: {
        listId: LIST_ID_SCHEMA,
        subscriptionId: { type: "string", minLength: 1, description: "The subscription's id, as returned by newsletter_create_subscription or newsletter_list_subscriptions." },
      },
    },
  },
  {
    name: "newsletter_resend_confirmation",
    inputExample: { subscriptionId: "example-subscription" },
    purpose: "Resend a double-opt-in confirmation email for a pending subscription after human confirmation.",
    description: `Resend a double-opt-in confirmation email for a pending subscription after a browser confirmation card, invalidating any prior confirmation links.
Use when: A pending subscriber never received or lost their opt-in confirmation email and needs a fresh link.
Don't use when: The person is not yet on the list — use newsletter_create_subscription instead; or you need to look up subscriptionId first — use newsletter_list_subscriptions instead.
Arguments: Required subscriptionId; obtain it from newsletter_list_subscriptions or newsletter_create_subscription.
Returns: { delivered: true, mailDeliveryAvailable: true } as a privacy-preserving acknowledgement when mail is enabled (does not reveal whether the subscription exists or is pending), { delivered: false, mailDeliveryAvailable: false, note } when mail delivery is disabled, or { delivered: false, cancelled, reason?, note } if the card is declined, expires or the run ends.
Side effects: Opens a human confirmation card and changes nothing if declined or cancelled. On confirmation, when mail is configured and the subscription is pending with a resolvable contact, invalidates prior tokens, writes a new confirmation token, and sends one confirmation email; sends no marketing content.
Fails when: The caller lacks admin.newsletter.subscriber.manage (NEWSLETTER_FORBIDDEN), subscriptionId is missing or invalid (ToolInputError), or approval is unavailable.
Keywords: resend confirmation, opt-in email, verification link. Examples: "Resend the confirmation email for this pending subscriber." / "Send a fresh double opt-in link to someone who lost theirs."`,
    sideEffects: MUTATES_DURABLE_STATE,
    authorization: { permission: "admin.newsletter.subscriber.manage" },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["subscriptionId"],
      properties: {
        subscriptionId: { type: "string", minLength: 1, description: "The subscription's id, as returned by newsletter_create_subscription or newsletter_list_subscriptions." },
      },
    },
  },
];

export type { AgentToolActorClassRule } from "@jini-ai/core";
