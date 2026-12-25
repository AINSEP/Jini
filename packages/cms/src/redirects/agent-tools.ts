import type { AgentToolDefinition as SharedAgentToolDefinition } from "@jini-ai/core";
import { defineTool, hostReadRef } from "@jini-ai/core";
import { MAX_IMPORT_BATCH_SIZE, MAX_PRIORITY, MAX_TARGET_LENGTH, MIN_PRIORITY, MIN_TARGET_LENGTH, VALID_STATUS_CODES } from "./redirects.js";
import { REDIRECT_MATCH_TYPES, REDIRECT_SOURCES, REDIRECT_STATUSES } from "./types.js";

/** The one permission every redirects tool requires; the handlers check the same value. */
export const MANAGE_REDIRECTS_PERMISSION = "admin.redirects.manage" as const;

/**
 * @file The Redirects domain's agent-tool catalog, in the same naming/callability shape every
 * other domain catalog uses.
 *
 * Purpose:
 * A static, in-process catalog describing every agent-callable tool this domain exposes. Every
 * entry maps 1:1 onto an operation a host's admin redirect routes already offer a human operator
 * — this catalog never names an operation the admin UI does not already perform.
 *
 * 2026-09-24 (tool-design audit F2/F3, dispatch item 3): `redirects_import` is now wired. It was
 * previously withheld as "a mass, immediate site-behavior change with no per-item human review
 * step" — but every rule still routes through the identical `createRedirect` chokepoint a single
 * `redirects_create` call uses (no validation bypassed at scale), each import row is reversible the
 * same way a single created rule is (`redirects_update`/`redirects_tombstone`), and a per-rule
 * failure never aborts the batch (`importRedirects`'s own `created`/`failed` split, EC-08) — the
 * same risk envelope as `redirects_create`/`redirects_update`, just N rows instead of one. It is not
 * a destructive/publish action, so the host's confirmation policy leaves ordinary creation/import
 * unconfirmed, same as `redirects_create`; `redirects_tombstone` separately requires approval, which
 * the host binds as tool metadata rather than this catalog declaring it.
 *
 * `redirects_create`/`redirects_update` both accept `override` (a rule that preempts already-live
 * content resolution rather than only filling a 404). This is real, meaningful behavior — but it is
 * gated by the exact same `admin.redirects.manage` permission as every other write here (no
 * separate, stronger gate exists for `override:true` today), it targets exactly one
 * named rule per call, and it is always reversible (`redirects_update`/`redirects_tombstone` can
 * undo it). That keeps it inside this catalog's ordinary single-record CRUD risk envelope rather
 * than warranting its own exclusion.
 *
 * How it relates to the project:
 * A server-side tool filter consumes this catalog to decide which tool names an agent session may
 * even see; `authorize()` enforces the actual permission checks at call time — this module only
 * declares the catalog shape, it performs no I/O and no enforcement itself.
 *
 * Architectural role:
 * `redirects` domain logic. Imports only the constants its own domain already enforces
 * (`redirects.ts`'s length/priority/status-code/batch-size bounds), so the published JSON Schemas
 * cannot drift from the validators.
 */

type AgentToolSideEffect = "none" | "mutates-durable-state" | "mints-token";

/**
 * A catalog entry. The shared definition's `inputSchema` is optional (a domain entry that IS
 * deliberately excluded carries no schema at all); every entry in this domain's own catalog is
 * wired, so every entry here declares one, published via `ToolDescriptor.inputSchema`
 * (`buildDomainRegistrations` in `@jini-ai/core` refuses to wire any tool lacking one).
 */
type AgentToolDefinition = SharedAgentToolDefinition & { sideEffects: AgentToolSideEffect };

const REDIRECT_ID_PROPERTY = {
  type: "string",
  minLength: 1,
  description: `A redirect rule's id, as returned by redirects_create or ${hostReadRef({ entity: "redirect" })}.`,
} as const;

const REDIRECT_ID_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["id"],
  properties: { id: REDIRECT_ID_PROPERTY },
} as const;

const MATCH_TYPE_PROPERTY = {
  type: "string",
  enum: ["exact", "prefix", "wildcard", "regex"],
  description:
    "How fromPattern is matched. 'exact': full-path equality. 'prefix': longest-prefix match. 'wildcard': glob with '*' captures. 'regex' is a valid value but is ALWAYS rejected by this write chokepoint today (gated behind a currently-off feature flag) — expect a validation error if you pass it.",
} as const;

const STATUS_CODE_PROPERTY = {
  type: "integer",
  enum: [...VALID_STATUS_CODES],
  description: "HTTP redirect status. 301/308 are permanent; 302/307 are temporary. 307/308 preserve the request method/body.",
} as const;

const TO_TARGET_PROPERTY = {
  type: "string",
  minLength: MIN_TARGET_LENGTH,
  maxLength: MAX_TARGET_LENGTH,
  description: `The destination: a site-relative path, or an absolute URL. An absolute target must resolve against this workspace's redirect-target allowlist; a site-relative target must stay on this site and must not resolve onto '/admin' or '/api' (the authenticated admin application, not public pages) — either way the write is refused. ${MIN_TARGET_LENGTH}-${MAX_TARGET_LENGTH} characters.`,
} as const;

const PRIORITY_PROPERTY = {
  type: "integer",
  minimum: MIN_PRIORITY,
  maximum: MAX_PRIORITY,
  description: `Tie-breaker within an equal-specificity band — higher wins. ${MIN_PRIORITY}-${MAX_PRIORITY}. Omit to default to ${MIN_PRIORITY}.`,
} as const;

const OVERRIDE_PROPERTY = {
  type: "boolean",
  description:
    "When true, this rule is consulted BEFORE live content resolution (it can redirect away from an already-published URL). Defaults to false, meaning the rule only fills the 404 path.",
} as const;

const LIST_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [],
  properties: {
    status: { type: "string", enum: [...REDIRECT_STATUSES], description: "Filter to rules in exactly this status. Omit to list every status." },
    source: {
      type: "string",
      enum: [...REDIRECT_SOURCES],
      description: "Filter to rules with exactly this provenance. Omit to list every source.",
    },
    matchType: { type: "string", enum: [...REDIRECT_MATCH_TYPES], description: "Filter to rules of exactly this match type. Omit to list every match type." },
  },
} as const;

const CREATE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["matchType", "fromPattern", "toTarget", "statusCode"],
  properties: {
    matchType: MATCH_TYPE_PROPERTY,
    fromPattern: { type: "string", minLength: 1, description: "The source path/pattern to match against incoming requests. Its decoded first segment cannot be 'admin' or 'api' (case-insensitive)." },
    toTarget: TO_TARGET_PROPERTY,
    statusCode: STATUS_CODE_PROPERTY,
    override: OVERRIDE_PROPERTY,
    priority: PRIORITY_PROPERTY,
  },
} as const;

const IMPORT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["rules"],
  properties: {
    rules: {
      type: "array",
      minItems: 1,
      maxItems: MAX_IMPORT_BATCH_SIZE,
      description: `Between 1 and ${MAX_IMPORT_BATCH_SIZE} new redirect rules. The result lists any rejected rules in failed.`,
      items: CREATE_SCHEMA,
    },
  },
} as const;

const UPDATE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["id"],
  properties: {
    id: REDIRECT_ID_PROPERTY,
    matchType: MATCH_TYPE_PROPERTY,
    fromPattern: { type: "string", minLength: 1, description: "The source path/pattern to match against incoming requests. Its decoded first segment cannot be 'admin' or 'api' (case-insensitive). Omit to leave unchanged." },
    toTarget: { ...TO_TARGET_PROPERTY, description: `${TO_TARGET_PROPERTY.description} Omit to leave unchanged.` },
    statusCode: STATUS_CODE_PROPERTY,
    status: {
      type: "string",
      enum: ["active", "disabled"],
      description:
        "'disabled' turns the rule off; 'active' turns it back on (on a rule in the Trash this restores it). To delete a rule, use redirects_tombstone, which moves it to the Trash. A rule in the Trash can't be edited until it is restored.",
    },
    override: OVERRIDE_PROPERTY,
    priority: PRIORITY_PROPERTY,
    expectedVersion: { type: "integer", minimum: 1, description: "The rule's version from redirects_list or redirects_get. The change is refused if the rule was edited since." },
  },
} as const;

const REDIRECTS_LIST_TOOL: AgentToolDefinition = defineTool({
  name: "redirects_list",
  inputExample: { status: "active" },
  purpose: "List the site’s URL redirect rules.",
  description: `List the site’s URL redirect rules.
Use when: You want to audit existing forwarding rules or see which ones are active or switched off.
Don't use when: You already have the id of a specific rule. Use redirects_get.
Arguments: With no filters, the list includes every rule outside the Trash.
Returns: Read rules for each source, destination, status, and id.
Side effects: Reads redirect rules without changing site routing.
Fails when: The filters are invalid or you cannot manage redirects.`,
  sideEffects: "none",
  authorization: { permission: MANAGE_REDIRECTS_PERMISSION },
  inputSchema: LIST_SCHEMA,
});

const REDIRECTS_GET_TOOL: AgentToolDefinition = defineTool({
  name: "redirects_get",
  inputExample: { id: "example-redirect" },
  purpose: "Read the source and destination of one redirect rule.",
  description: `Read the source and destination of one redirect rule.
Use when: You have a rule id and need to see what matches it, where it sends visitors, or its response code.
Don't use when: You want traffic counts. Use redirects_get_hits.
Arguments: Get the id from redirects_list or an earlier redirect result.
Returns: Read rule for the source pattern, destination, status code, and whether it is enabled.
Side effects: Reads the rule without changing it.
Fails when: The id is missing, the rule cannot be found, or you cannot manage redirects.`,
  sideEffects: "none",
  authorization: { permission: MANAGE_REDIRECTS_PERMISSION },
  inputSchema: REDIRECT_ID_SCHEMA,
});

const REDIRECTS_GET_HITS_TOOL: AgentToolDefinition = defineTool({
  name: "redirects_get_hits",
  inputExample: { id: "example-redirect" },
  purpose: "Check how often one redirect has been used.",
  description: `Check how often one redirect has been used.
Use when: You are deciding whether an old redirect still receives traffic.
Don't use when: You want to see where the redirect points. Use redirects_get.
Arguments: Get the redirect id from redirects_list or an earlier redirect result.
Returns: Read stats.hitCount and stats.lastHitAt. A rule with no recorded use has a count of zero.
Side effects: Reads traffic totals without changing the rule.
Fails when: The rule cannot be found or you cannot manage redirects.`,
  sideEffects: "none",
  authorization: { permission: MANAGE_REDIRECTS_PERMISSION },
  inputSchema: REDIRECT_ID_SCHEMA,
});

const REDIRECTS_CREATE_TOOL: AgentToolDefinition = defineTool({
  name: "redirects_create",
  inputExample: { matchType: "exact", fromPattern: "/old-about", toTarget: "/about", statusCode: 301 },
  purpose: "Create a redirect from an old URL to a new destination.",
  description: `Create a redirect from an old URL to a new destination.
Use when: You moved a page or need a new forwarding rule for one URL or pattern.
Don't use when: You want to change an existing rule or add many rules. Use redirects_update or redirects_import.
Arguments: Choose a matching rule and use a public site path or an approved external address. A one-hop chain can be shortened to the final destination.
Returns: Read rule for the saved redirect, including its id and destination.
Side effects: Saves a new rule that can forward matching public requests.
Fails when: Duplicate exact matches, loops, protected paths, disallowed targets, or insufficient permission prevent the write.`,
  sideEffects: "mutates-durable-state",
  authorization: { permission: MANAGE_REDIRECTS_PERMISSION },
  inputSchema: CREATE_SCHEMA,
});

const REDIRECTS_UPDATE_TOOL: AgentToolDefinition = defineTool({
  name: "redirects_update",
  inputExample: { id: "example-redirect", status: "disabled" },
  purpose: "Change an existing URL redirect rule.",
  description: `Change an existing URL redirect rule.
Use when: You want to change a destination, status code, or whether a redirect is switched on.
Don't use when: You want to add a new rule or move a rule to the Trash. Use redirects_create or redirects_tombstone.
Arguments: Get the rule id from redirects_list. Supply only the fields you want to change, plus expectedVersion so a newer edit is not overwritten.
Returns: Read rule for the updated source, destination, and status.
Side effects: Saves the fields you provide. Omitted fields stay as they were.
Fails when: The rule is missing, the proposed redirect is invalid or unsafe, or you lack permission.`,
  sideEffects: "mutates-durable-state",
  authorization: { permission: MANAGE_REDIRECTS_PERMISSION },
  inputSchema: UPDATE_SCHEMA,
});

const REDIRECTS_TOMBSTONE_TOOL: AgentToolDefinition = defineTool({
  name: "redirects_tombstone",
  inputExample: { id: "example-redirect" },
  purpose: "Move a URL redirect to the Trash.",
  description: `Move a URL redirect to the Trash.
Use when: You want to remove a redirect from the rule list and keep it restorable.
Don't use when: You want to switch a rule off while keeping it listed. Use redirects_update with disabled status.
Arguments: Use the rule id from redirects_list. You can restore it from the Trash or set its status to active with redirects_update.
Returns: Read rule for the removed rule and tombstoned for its removal status.
Side effects: Stops matching public requests and moves the rule to the Trash. Repeating the removal has no additional effect.
Fails when: The rule cannot be found or the removal is not allowed.`,
  sideEffects: "mutates-durable-state",
  authorization: { permission: MANAGE_REDIRECTS_PERMISSION },
  inputSchema: REDIRECT_ID_SCHEMA,
});

const REDIRECTS_IMPORT_TOOL: AgentToolDefinition = defineTool({
  name: "redirects_import",
  inputExample: { rules: [{ matchType: "exact", fromPattern: "/old-about", toTarget: "/about", statusCode: 301 }] },
  purpose: "Create several URL redirects in one batch.",
  description: `Create several URL redirects in one batch.
Use when: You moved many URLs and have the old and new addresses for each.
Don't use when: You need to edit existing redirects or add only one rule. Use redirects_update or redirects_create.
Arguments: Pass an array of rules. Each rule needs the same details you would use to create one redirect.
Returns: Read created for saved rules and failed for individual rows that could not be saved.
Side effects: Saves each accepted redirect. A rejected row does not undo other saved rows.
Fails when: A malformed array, too many rows, or insufficient permission prevents the batch. Invalid individual redirects are reported in failed.`,
  sideEffects: "mutates-durable-state",
  authorization: { permission: MANAGE_REDIRECTS_PERMISSION },
  inputSchema: IMPORT_SCHEMA,
});

/**
 * The Redirects domain's fixed agent-tool catalog — see this file's header for the one
 * withheld operation and why.
 *
 * @complexity O(1) — a fixed, statically-defined list.
 * @overallScore 100
 */
export function getRedirectsAgentToolCatalog(): AgentToolDefinition[] {
  return [
    REDIRECTS_LIST_TOOL,
    REDIRECTS_GET_TOOL,
    REDIRECTS_GET_HITS_TOOL,
    REDIRECTS_CREATE_TOOL,
    REDIRECTS_UPDATE_TOOL,
    REDIRECTS_TOMBSTONE_TOOL,
    REDIRECTS_IMPORT_TOOL,
  ];
}
