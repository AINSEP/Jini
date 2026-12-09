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
  description: "Replaces a webhook subscription's label, HTTPS targetUrl and topics by subscriptionId. Supply all three fields; use {{read:webhook_subscription}} to read current values first. Returns {subscription}, with signing version metadata but no secret. Status and signing generation stay unchanged. Missing ids, empty labels/topics, malformed targets, denied permission and disallowed egress are refused. Requires admin.integrations.manage. Pass expectedVersion from {{read:webhook_subscription}}; if someone changed it since, nothing is saved and you must re-read.",
  sideEffects: "mutates-durable-state", authorization: { permission: MANAGE_INTEGRATIONS_PERMISSION },
  inputSchema: { type: "object", additionalProperties: false, required: ["subscriptionId", "label", "targetUrl", "topics", "expectedVersion"], properties: {
    expectedVersion: { type: "integer", minimum: 0, description: "The record's version from {{read:webhook_subscription}}. Required." },
    subscriptionId: { type: "string", minLength: 1 }, label: { type: "string", minLength: 1 }, targetUrl: { type: "string", minLength: 1 }, topics: { type: "array", minItems: 1, items: { type: "string" } },
  } },
};

const LIST_SUBSCRIPTIONS_TOOL: AgentToolDefinition = {
  name: "webhooks_list_subscriptions",
  description: "Lists the workspace's webhook subscriptions, each annotated with its most recent delivery attempt (if any). Read-only.",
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
  description: "Fetches the delivery log (status, attempts, last response, timestamps) for one webhook subscription, newest first.",
  sideEffects: "none",
  authorization: { permission: MANAGE_INTEGRATIONS_PERMISSION },
  inputSchema: GET_DELIVERIES_SCHEMA,
};

const CREATE_SUBSCRIPTION_TOOL: AgentToolDefinition = {
  name: "webhooks_create_subscription",
  inputExample: { label: "Post notifications", targetUrl: "https://example.com/webhooks/site", topics: ["post.published"] },
  description:
    "Creates a new webhook subscription. Starts active at signing-secret generation 1 — the signing secret itself is never generated or exposed by this tool (it is derived at delivery time from the install site key, never stored).",
  sideEffects: "mutates-durable-state",
  authorization: { permission: MANAGE_INTEGRATIONS_PERMISSION },
  inputSchema: CREATE_SUBSCRIPTION_SCHEMA,
};

const PAUSE_SUBSCRIPTION_TOOL: AgentToolDefinition = {
  name: "webhooks_pause_subscription",
  inputExample: { subscriptionId: "post-notifications", paused: true },
  description: "Pauses or resumes a webhook subscription's deliveries. One tool, both directions (paused defaults to true). Refused if the subscription is already deleted (disabled).",
  sideEffects: "mutates-durable-state",
  authorization: { permission: MANAGE_INTEGRATIONS_PERMISSION },
  inputSchema: PAUSE_SUBSCRIPTION_SCHEMA,
};

const DELETE_SUBSCRIPTION_TOOL: AgentToolDefinition = {
  name: "webhooks_delete_subscription",
  inputExample: { subscriptionId: "post-notifications" },
  description:
    "Soft-deletes a webhook subscription (never row-deleted, for audit durability). Safe to call again on an already-deleted subscription — it does not error, though disabledAt/updatedAt are stamped again.",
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
