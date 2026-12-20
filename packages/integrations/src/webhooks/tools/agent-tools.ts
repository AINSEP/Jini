import type { AgentToolDefinition as SharedAgentToolDefinition } from "@jini-ai/core";


const MANAGE_INTEGRATIONS_PERMISSION = "admin.integrations.manage";

/**
 * @file The Integrations (webhooks) domain's agent-tool catalog, instantiating the
 * naming/callability convention (the same shape every other domain catalog uses).
 *
 * Six tools cover list, create, update, pause/resume, soft delete and delivery reads.
 * Owner 2026-10-09 authorized subscription edits. Records expose signing generations,
 * never signing secrets. Signing-secret operations stay excluded:
 *   - Signing-secret rotation/generation/reveal. `signing.ts`/`signing.keyring.ts`/`keyring.env.ts`/
 *     `keyring.memory.ts` derive a subscription's HMAC signing secret via
 *     `KeyringPort.deriveSigningSecret` (HKDF over the install site key) at delivery time — the
 *     secret is NEVER stored, and no admin route reveals, regenerates, or rotates it (there is no
 *     rotation admin route at all yet; `WebhookSubscriptionRecord.previousSecretVersion` exists in
 *     the type but nothing currently writes a rotation). Even if such a route existed, site-key /
 *     signing-secret material is credential-adjacent in exactly the same class as Identity's
 *     excluded `resetUserPassword`: reachable-by-prompt-injection agent access to a lever that
 *     controls what a third party trusts as an authentic webhook from this workspace is a
 *     capability the admin UI reserves for a human, not this catalog's default. Defaults to
 *     EXCLUDED regardless of whether a future admin route surfaces it.
 *
 * How it relates to the project:
 * The server-side tool filter consumes this catalog to decide which tool names an agent
 * session may even see; `authorize()` enforces the actual permission checks at call
 * time — this module only declares the catalog shape, it performs no I/O and no enforcement itself.
 *
 * Architectural role:
 * `integrations` domain logic. No dependencies — `WebhookTopic` is a plain `string` (the topic
 * catalog is the domain-event name namespace, not a fixed enum this file could import without
 * depending on every event-emitting domain), so `topics` is published as a free-form string array,
 * validated (non-empty after trim, de-duplicated, at least one required) by `subscriptions.ts`
 * itself, same as the admin UI's own free-text topic entry.
 */

/**
 * JSON Schema for this tool's `input`, published via `ToolDescriptor.inputSchema`
 * (the core kit's `buildDomainRegistrations`, which refuses to wire any
 * tool lacking one). Every entry in this catalog is wired, so this is required, not optional —
 * mirrors the user-management catalog's identical reasoning.
 */
export type AgentToolDefinition = SharedAgentToolDefinition & { inputSchema: Readonly<Record<string, unknown>> };

const SUBSCRIPTION_ID_PROPERTY = {
  type: "string",
  minLength: 1,
  description: "A webhook subscription's id, as returned by webhooks_create_subscription or {{read:webhook_subscription}}.",
} as const;

const SUBSCRIPTION_ID_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["subscriptionId"],
  properties: { subscriptionId: SUBSCRIPTION_ID_PROPERTY },
} as const;

const LABEL_PROPERTY = { type: "string", minLength: 1, description: "Human-readable label shown in the admin UI." } as const;

const TARGET_URL_PROPERTY = {
  type: "string",
  minLength: 1,
  description: "The absolute https:// URL deliveries are POSTed to. Must be https and must resolve against this workspace's egress allowlist, or the write is refused.",
} as const;

const TOPICS_PROPERTY = {
  type: "array",
  minItems: 1,
  items: { type: "string", minLength: 1 },
  description:
    "Event topics this subscription matches (e.g. 'post.published'). At least one is required; blanks are dropped and duplicates de-duplicated. A trailing '.*' matches every action for an entity.",
} as const;

const CREATE_SUBSCRIPTION_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["label", "targetUrl", "topics"],
  properties: {
    label: LABEL_PROPERTY,
    targetUrl: TARGET_URL_PROPERTY,
    topics: TOPICS_PROPERTY,
  },
} as const;

const PAUSE_SUBSCRIPTION_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["subscriptionId"],
  properties: {
    subscriptionId: SUBSCRIPTION_ID_PROPERTY,
    paused: { type: "boolean", description: "true (default) pauses delivery; false resumes an already-paused subscription back to active. Cannot resume a deleted (disabled) subscription." },
  },
} as const;

const GET_DELIVERIES_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["subscriptionId"],
  properties: {
    subscriptionId: SUBSCRIPTION_ID_PROPERTY,
    limit: { type: "integer", minimum: 1, description: "Max rows to return, newest first. Defaults to 50; capped at 200 regardless of what is requested." },
  },
} as const;

const UPDATE_SUBSCRIPTION_TOOL: AgentToolDefinition = {
  name: "webhooks_update_subscription",
  inputExample: { subscriptionId: "post-notifications", label: "Post notifications", targetUrl: "https://example.com/webhooks/site", topics: ["post.published"], expectedVersion: 3 },
  purpose: "Replace a webhook subscription's label, HTTPS target URL, and topics with version-checked optimistic concurrency.",
  description: `Replaces a webhook subscription's label, HTTPS targetUrl, and event topics by subscriptionId using optimistic concurrency via expectedVersion.
Use when: Renaming a webhook subscription, changing its HTTPS destination URL, or updating the list of event topics it subscribes to.
Don't use when: Creating a new webhook subscription — use webhooks_create_subscription instead; pausing or resuming deliveries — use webhooks_pause_subscription instead; soft-deleting a subscription — use webhooks_delete_subscription instead; inspecting current fields and version before updating — use {{read:webhook_subscription}} or webhooks_list_subscriptions first.
Arguments: subscriptionId (required non-empty string), label (required non-empty string), targetUrl (required absolute https:// URL allowed by workspace egress policy), topics (required non-empty array of event topic strings; blanks dropped and duplicates de-duplicated), and expectedVersion (required non-negative integer version from {{read:webhook_subscription}}). Supply all three editable fields because this is a full replacement.
Returns: {subscription} containing {id, label, targetUrl, topics, status, secretVersion, previousSecretVersion, createdAt, updatedAt, disabledAt, version, lastDelivery} with signing version metadata only (never a signing secret).
Side effects: Updates label, targetUrl, topics, updatedAt, and increments version on the subscription record. Does not change status (active/paused/disabled) or signing-secret generation.
Fails when: Caller lacks admin.integrations.manage (WEBHOOKS_FORBIDDEN), subscriptionId does not exist (WEBHOOKS_SUBSCRIPTION_NOT_FOUND), label/topics/targetUrl are invalid or disallowed by egress policy (WEBHOOKS_VALIDATION_FAILED), someone else modified the record since expectedVersion (VERSION_CONFLICT; nothing is saved — re-read and retry), or required fields or expectedVersion are missing or malformed (ToolInputError).
Keywords: update webhook, edit webhook URL, change webhook topics. Example requests: "Change the URL and events for our post-notifications webhook." "Update the label on an existing webhook subscription."`,
  sideEffects: "mutates-durable-state", authorization: { permission: MANAGE_INTEGRATIONS_PERMISSION },
  inputSchema: { type: "object", additionalProperties: false, required: ["subscriptionId", "label", "targetUrl", "topics", "expectedVersion"], properties: {
    expectedVersion: { type: "integer", minimum: 0, description: "The record's version from {{read:webhook_subscription}}. Required." },
    subscriptionId: { type: "string", minLength: 1 }, label: { type: "string", minLength: 1 }, targetUrl: { type: "string", minLength: 1 }, topics: { type: "array", minItems: 1, items: { type: "string" } },
  } },
};

const LIST_SUBSCRIPTIONS_TOOL: AgentToolDefinition = {
  name: "webhooks_list_subscriptions",
  purpose: "List all webhook subscriptions in this workspace along with each subscription's most recent delivery.",
  description: `Lists every webhook subscription in this workspace, each annotated with its most recent delivery attempt (if any) and signing version metadata without exposing any signing secrets.
Use when: Reviewing configured webhook endpoints, finding a subscriptionId and current version before editing/pausing/deleting, or checking each subscription's status and last delivery result.
Don't use when: Reading the full delivery attempt history for one subscription — use webhooks_get_deliveries instead; creating or modifying a subscription — use webhooks_create_subscription or webhooks_update_subscription instead.
Arguments: Takes no arguments (omit input or pass an empty object {}).
Returns: {subscriptions: [{id, label, targetUrl, topics, status, secretVersion, previousSecretVersion, createdAt, updatedAt, disabledAt, version, lastDelivery}]}. lastDelivery is the latest delivery view ({id, subscriptionId, eventId, topic, status, attempts, nextAttemptAt, lastResponseStatus, lastError, signedWithVersion, createdAt, deliveredAt, deadAt}) or null. Pass id as subscriptionId to webhooks_get_deliveries, webhooks_update_subscription, webhooks_pause_subscription, or webhooks_delete_subscription.
Side effects: None; read-only workspace query that never exposes signing secrets.
Fails when: Caller lacks admin.integrations.manage (WEBHOOKS_FORBIDDEN) or unexpected input keys are passed (ToolInputError).
Keywords: list webhooks, webhook subscriptions, outbound webhooks. Example requests: "Show me all the webhooks set up for this site." "Which webhook subscriptions are active right now?"`,
  sideEffects: "none",
  authorization: { permission: MANAGE_INTEGRATIONS_PERMISSION },
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: [],
    properties: {},
  },
};

const GET_DELIVERIES_TOOL: AgentToolDefinition = {
  name: "webhooks_get_deliveries",
  inputExample: { subscriptionId: "post-notifications", limit: 10 },
  purpose: "Fetch the recent delivery log for one webhook subscription, newest first.",
  description: `Fetches the delivery attempt log (status, attempts, HTTP response status, error message, signing generation, and timestamps) for one webhook subscription, ordered newest first.
Use when: Debugging why a webhook endpoint is failing, checking whether a specific event was delivered or retried, or inspecting response codes and errors for a subscription.
Don't use when: Finding subscription IDs or checking only the single latest delivery across all subscriptions — use webhooks_list_subscriptions instead; pausing or editing a failing subscription — use webhooks_pause_subscription or webhooks_update_subscription instead.
Arguments: subscriptionId (required non-empty string from webhooks_list_subscriptions or webhooks_create_subscription) and optional limit (1–200 as a whole number; defaults to 50).
Returns: {deliveries: [{id, subscriptionId, eventId, topic, status, attempts, nextAttemptAt, lastResponseStatus, lastError, signedWithVersion, createdAt, deliveredAt, deadAt}]}, sorted newest first by createdAt.
Side effects: None; read-only delivery log query. Does not retry or resend any webhook delivery.
Fails when: Caller lacks admin.integrations.manage (WEBHOOKS_FORBIDDEN), subscriptionId does not exist in this workspace (WEBHOOKS_SUBSCRIPTION_NOT_FOUND), or subscriptionId is missing or limit is not a finite number (ToolInputError).
Keywords: webhook deliveries, webhook logs, failed webhook attempts. Example requests: "Why is our post-notifications webhook failing to deliver?" "Show the last 10 delivery attempts for this webhook."`,
  sideEffects: "none",
  authorization: { permission: MANAGE_INTEGRATIONS_PERMISSION },
  inputSchema: GET_DELIVERIES_SCHEMA,
};

const CREATE_SUBSCRIPTION_TOOL: AgentToolDefinition = {
  name: "webhooks_create_subscription",
  inputExample: { label: "Post notifications", targetUrl: "https://example.com/webhooks/site", topics: ["post.published"] },
  purpose: "Create a new active webhook subscription for an HTTPS endpoint and one or more event topics.",
  description: `Creates a new webhook subscription that starts active at signing-secret generation 1 without generating, storing, or exposing any signing secret (secrets are derived at delivery time from the install site key).
Use when: Registering a new HTTPS endpoint to receive outbound webhook events for one or more topics (for example "post.published" or a wildcard like "post.*").
Don't use when: Updating an existing subscription's label, URL, or topics — use webhooks_update_subscription instead; resuming a paused subscription — use webhooks_pause_subscription instead; checking existing subscriptions first — use webhooks_list_subscriptions.
Arguments: label (required non-empty string shown in the admin UI), targetUrl (required absolute https:// URL allowed by this workspace's egress allowlist), and topics (required non-empty array of event topic strings; blanks are dropped and duplicates de-duplicated).
Returns: {subscription} containing {id, label, targetUrl, topics, status ("active"), secretVersion (1), previousSecretVersion (null), createdAt, updatedAt, disabledAt (null), version, lastDelivery (null)}. Use subscription.id for follow-up calls.
Side effects: Inserts a new durable webhook subscription record attributed to the calling principal (with createdByKind "agent"). Never stores or reveals a signing secret and does not immediately fire a test delivery.
Fails when: Caller lacks admin.integrations.manage (WEBHOOKS_FORBIDDEN), label/topics/targetUrl fail validation or targetUrl is not https:// or is blocked by the egress allowlist (WEBHOOKS_VALIDATION_FAILED), or required string fields are missing or non-string (ToolInputError).
Keywords: create webhook, add webhook endpoint, subscribe to site events. Example requests: "Set up a new webhook to notify our server whenever a post is published." "Create a webhook subscription pointing to https://example.com/hook."`,
  sideEffects: "mutates-durable-state",
  authorization: { permission: MANAGE_INTEGRATIONS_PERMISSION },
  inputSchema: CREATE_SUBSCRIPTION_SCHEMA,
};

const PAUSE_SUBSCRIPTION_TOOL: AgentToolDefinition = {
  name: "webhooks_pause_subscription",
  inputExample: { subscriptionId: "post-notifications", paused: true },
  purpose: "Pause or resume outbound deliveries for an active or paused webhook subscription.",
  description: `Pauses an active webhook subscription or resumes a paused one back to active; one tool handles both directions via the paused boolean.
Use when: Temporarily halting outbound deliveries to a webhook endpoint (paused: true, the default) or turning a paused subscription back on (paused: false).
Don't use when: Permanently disabling a subscription — use webhooks_delete_subscription instead; re-enabling a soft-deleted ("disabled") subscription (disabled is terminal — create a new one with webhooks_create_subscription); changing URL, label, or topics — use webhooks_update_subscription instead.
Arguments: subscriptionId (required non-empty string from webhooks_list_subscriptions) and optional paused (boolean, defaults to true to pause; pass false to resume).
Returns: {subscription} containing the updated {id, label, targetUrl, topics, status ("paused" | "active"), secretVersion, previousSecretVersion, createdAt, updatedAt, disabledAt, version, lastDelivery (null)}.
Side effects: Flips the subscription's durable status between "active" and "paused" and updates updatedAt/version. Does not alter label, targetUrl, topics, signing generation, or delivery history.
Fails when: Caller lacks admin.integrations.manage (WEBHOOKS_FORBIDDEN), subscriptionId does not exist (WEBHOOKS_SUBSCRIPTION_NOT_FOUND), the subscription is already soft-deleted with status "disabled" (WEBHOOKS_VALIDATION_FAILED), the record changes before the write (VERSION_CONFLICT), or subscriptionId/paused have invalid types (ToolInputError).
Keywords: pause webhook, resume webhook, stop webhook deliveries. Example requests: "Temporarily pause deliveries for our post-notifications webhook." "Turn that paused webhook back on."`,
  sideEffects: "mutates-durable-state",
  authorization: { permission: MANAGE_INTEGRATIONS_PERMISSION },
  inputSchema: PAUSE_SUBSCRIPTION_SCHEMA,
};

const DELETE_SUBSCRIPTION_TOOL: AgentToolDefinition = {
  name: "webhooks_delete_subscription",
  inputExample: { subscriptionId: "post-notifications" },
  purpose: "Permanently soft-delete (disable) a webhook subscription after human confirmation.",
  description: `Soft-deletes a webhook subscription by setting status to "disabled" and stamping disabledAt after explicit human confirmation (the row is retained for audit durability, but cannot be reactivated).
Use when: Permanently removing a webhook subscription so it will never deliver events again.
Don't use when: Temporarily stopping deliveries so you can turn them back on later — use webhooks_pause_subscription instead; editing the endpoint URL or topics — use webhooks_update_subscription instead; viewing existing subscriptions — use webhooks_list_subscriptions instead.
Arguments: subscriptionId (required non-empty string from webhooks_list_subscriptions).
Returns: On confirmation, {deleted: true, cancelled: false, subscription} with status "disabled" and disabledAt set; on user decline, {deleted: false, cancelled: true, subscription}; on expiration or run abort, {deleted: false, cancelled: false, reason, note} (or {deleted: false, ...notConfirmedResult}).
Side effects: Displays a human confirmation dialog; on confirmation, permanently transitions the subscription to status "disabled" and stamps disabledAt/updatedAt (irreversible — disabled subscriptions cannot be resumed, though calling again on an already-disabled subscription succeeds and re-stamps timestamps). Does not hard-delete the audit row or delivery history. Changes nothing if declined, expired, or abandoned.
Fails when: Caller lacks admin.integrations.manage at prepare or confirm time (WEBHOOKS_FORBIDDEN), subscriptionId does not exist (WEBHOOKS_SUBSCRIPTION_NOT_FOUND), subscriptionId is missing or the subscription changed while the confirmation dialog was open (ToolInputError; nothing is deleted and a new confirmation is required).
Keywords: delete webhook, remove webhook subscription, disable webhook permanently. Example requests: "Delete the old post-notifications webhook permanently." "Remove this unused webhook subscription."`,
  // Classified `deletes-durable-state`, not `mutates-durable-state`, despite being a soft
  // delete at the storage layer: the same "no agent-reachable undo" standard that justifies
  // `content_post_delete`'s classification (the post tool wiring) applies
  // here too. Once disabled there is no un-disable/reactivate path anywhere in this domain —
  // `pauseSubscription` explicitly refuses once `status === "disabled"` — so from an agent's
  // (or this tool's caller's) perspective the effect is as final as a hard delete, even though
  // the row survives for audit. See the matching comment on `webhooksDerivedRisk` in `tool-registrations.ts`.
  sideEffects: "deletes-durable-state",
  authorization: { permission: MANAGE_INTEGRATIONS_PERMISSION },
  inputSchema: SUBSCRIPTION_ID_SCHEMA,
};

/**
 * The six webhook tools; signing-secret rotation, generation and reveal remain excluded.
 *
 * @complexity O(1) — a fixed, statically-defined list.
 * @overallScore 100
 */
export function getWebhooksAgentToolCatalog(): AgentToolDefinition[] {
  return [UPDATE_SUBSCRIPTION_TOOL, LIST_SUBSCRIPTIONS_TOOL, GET_DELIVERIES_TOOL, CREATE_SUBSCRIPTION_TOOL, PAUSE_SUBSCRIPTION_TOOL, DELETE_SUBSCRIPTION_TOOL];
}
