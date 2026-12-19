import { arg, defineTool, type AgentToolDefinition } from "@jini-ai/core";
/**
 * @file the Collections content-types agent-tool catalog, instantiating
 * a naming/callability convention (mirrors `features/database/agent-tools.ts`'s
 * shape for this domain).
 *
 * Purpose:
 * A static, in-process catalog describing every agent-callable tool this domain exposes and the
 * permission/actor-class rule each one carries. `collections_content_type_list` (admin-UI-backend-
 * gap closure, mirroring the host app's `src/server/inbound/admin-http/routes/content-types/list.ts`) and `collections_plan_cleanup` are
 * both free reads (`admin.collections.read`, `sideEffects:'none'`) — the former lists the registry,
 * the latter only recomputes and returns an eligibility plan. `collections_execute_cleanup` is the
 * one destructive tool, gated to
 * `admin.collections.manage` and restricted to `confirmer-must-equal-own-delegatedBy`. There is
 * deliberately no `collections_confirm_cleanup` tool and no tool description implying an agent can
 * perform the confirm step — confirmation of a destructive cleanup is human-UI-only (mirrors
 * the Database library's "Restore is a Recovery tool, not a Database tool" discipline: a lever an agent must
 * never be handed directly).
 *
 * How it relates to the project:
 * The server-side tool filter consumes this catalog to decide which tool names an agent
 * session may even see; `authorize` and the confirmation-token gateway (`core/gated-mutations`)
 * enforce the actual permission/actor-class checks at call time — this module only declares the
 * catalog shape, it performs no I/O and no enforcement itself.
 *
 * Architectural role:
 * `features/content-types` domain logic. Performs no I/O and no enforcement. Depends only on this
 * package's own `types.ts` (the field-kind enum) and `index-provisioning.ts` (the identifier
 * grammar pattern) — imported so the published JSON Schemas cannot drift from the single sources
 * of those two values, rather than restating either.
 * See docs/decisions/DR-001-safe-schema-and-index-transitions.md.
 */

import { IDENTIFIER_GRAMMAR_PATTERN } from "./index-provisioning.js";
import { CONTENT_TYPE_FIELD_KINDS } from "./types.js";

const MUTATES_DURABLE_STATE = "mutates-durable-state";
const ADMIN_COLLECTIONS_MANAGE = "admin.collections.manage";






/**
   * JSON Schema for this tool's `input`, published to the model via `ToolDescriptor.inputSchema`
   * (`assistant/tool-registrations.ts`). Optional because the two cleanup entries are not wired to
   * handlers yet and their input shape is not designed; `tool-registrations.ts` asserts that every
   * tool it DOES wire has one.
   *
   * These schemas are hand-authored, and enforcement lives elsewhere — `field-defs.ts` for
   * structure and `write-service.ts`'s chain for the domain rules. That is a
   * deliberate two-artifact design, so the pair is pinned against drift by a fixture corpus in
   * `packages/cms/src/content-types/__tests__/agent-tools.schema-agreement.test.ts`. The two values a schema would
   * otherwise duplicate — the field-kind enum and the identifier grammar — are imported from their
   * single sources rather than restated.
 * See docs/decisions/DR-001-safe-schema-and-index-transitions.md.
 *
 * One entry of a `fields` array, as published to the model. Mirrors what `field-defs.ts` enforces. */
const FIELD_DEF_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["name", "kind", "required", "queryable"],
  properties: {
    name: {
      type: "string",
      pattern: IDENTIFIER_GRAMMAR_PATTERN,
      description: "Field name. Lowercase letters, digits and underscores; must start with a letter; max 64 characters.",
    },
    kind: {
      type: "string",
      enum: [...CONTENT_TYPE_FIELD_KINDS],
      description:
        "One of the supported storage kinds. No other value is accepted. 'json' is storage-only: it may not be combined with queryable: true.",
    },
    required: { type: "boolean", description: "Whether an entry must supply this field. Must be a real boolean, not a string." },
    queryable: {
      type: "boolean",
      description: "Whether this field gets a queryable index. Must be a real boolean, not a string. At most 20 queryable fields per content type.",
    },
  },
} as const;

/** The input shape of the one read tool this catalog carries — it takes no arguments. */
const NO_INPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [],
  properties: {},
} as const;

/** The `fields` property shared by `define` and `update_fields`. */
const FIELDS_SCHEMA = {
  type: "array",
  maxItems: 500,
  items: FIELD_DEF_SCHEMA,
  description: "The COMPLETE field list. Both tools that accept it replace the whole schema — omitted fields are dropped, not preserved.",
} as const;

/** `expectedVersion` — present on every tool that mutates an existing content type (OCC). */
const EXPECTED_VERSION_SCHEMA = {
  type: "integer",
  description: "The content type's current `version`, for optimistic concurrency. Read it first; a stale value is rejected with VersionConflictError rather than overwriting.",
} as const;

/** The input schema shared by the three lifecycle transitions, which take exactly `{key, expectedVersion}`. */
const LIFECYCLE_INPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["key", "expectedVersion"],
  properties: {
    key: { type: "string", pattern: IDENTIFIER_GRAMMAR_PATTERN, description: "The content type's key." },
    expectedVersion: EXPECTED_VERSION_SCHEMA,
  },
} as const;

const COLLECTION_AVAILABILITY_TOOL = "collection_type_set_availability";
export const collectionAvailabilityActions = ["deprecate", "reactivate"] as const;
export const collectionAvailabilityCoverage = {
  collections_content_type_deprecate: { tool: COLLECTION_AVAILABILITY_TOOL, args: { action: "deprecate" } },
  collections_content_type_reactivate: { tool: COLLECTION_AVAILABILITY_TOOL, args: { action: "reactivate" } },
} as const;

/**
 * — the Collections content-types domain's fixed agent-tool catalog.
 *
 * `collections_content_type_list` is ordered first, mirroring `packages/user-management/src/server/agent-tools.ts`'s
 * "read-tools-first" convention: a model cannot call `update_fields`/`deprecate`/`reactivate`/
 * `tombstone` without a `key` and current `expectedVersion`, and this is the only way to learn
 * either for a content type it did not itself just create.
 * See docs/decisions/DR-001-safe-schema-and-index-transitions.md.
 */
export const contentTypesAgentToolCatalog: AgentToolDefinition[] = [
  defineTool({
    name: "collections_content_type_list",
    inputExample: {},
    purpose: "List the collection types and their fields.",
    description: `List the collection types and their fields.
Use when: You need to see which collection types exist, which are active, or which fields their records accept.
Don't use when: You want the saved records within a collection. Use collections_entry_list.
Arguments: This lists definitions on the current site. It takes no arguments.
Returns: Read contentTypes for each type’s key, label, status, version, and fields.
Side effects: Reads definitions without changing them.
Fails when: You lack access to read collections or the list cannot be loaded.`,
    sideEffects: "none",
    authorization: { permission: "admin.collections.read" },
    inputSchema: NO_INPUT_SCHEMA,
  }),
  {
    name: "collections_plan_cleanup",
    description: "Recomputes and returns the destructive-removal eligibility plan for a tombstoned content type. Read-only; performs no removal.",
    sideEffects: "none",
    authorization: { permission: "admin.collections.read" },
  },
  {
    name: "collections_execute_cleanup",
    description: "Executes the destructive, atomic removal of a tombstoned content type and all of its scoped rows, using a previously redeemed token.",
    sideEffects: MUTATES_DURABLE_STATE,
    authorization: { permission: ADMIN_COLLECTIONS_MANAGE },
    actorClassRule: "confirmer-must-equal-own-delegatedBy",
  },
  defineTool({
    name: "collections_content_type_define",
    inputExample: { key: "books", label: "Books", fields: [{ name: "author", kind: "text", required: true, queryable: true }] },
    purpose: "Define a new collection type and its fields.",
    description: `Define a new collection type and its fields.
Use when: You need a new kind of item such as a product, event, or recipe with its own fields.
Don't use when: You need to add records to an existing collection or edit its definition. Use collections_entry_create or collections_content_type_update_fields.
Arguments: Choose a permanent key. Include each field with its data kind and whether it is required or searchable.
Returns: Read contentType for the new key, version, and field definitions.
Side effects: Registers a new active collection type and prepares search indexes for fields that request them.
Fails when: The key is reserved or taken, a field definition is invalid, or you lack permission.`,
    sideEffects: MUTATES_DURABLE_STATE,
    authorization: { permission: ADMIN_COLLECTIONS_MANAGE },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["key", "label", "fields"],
      properties: {
        key: {
          type: "string",
          pattern: IDENTIFIER_GRAMMAR_PATTERN,
          description: "Permanent identifier for the content type. Cannot be changed later. 'post' and 'page' are permanently reserved and will be rejected. Host-reserved route keys (such as 'admin' or 'api') are also rejected when configured.",
        },
        label: arg.string({ description: "Name shown for this collection type in administration." }),
        fields: FIELDS_SCHEMA,
      },
    },
  }),
  defineTool({
    name: "collections_content_type_update_fields",
    inputExample: { key: "books", expectedVersion: 1, fields: [{ name: "author", kind: "text", required: true, queryable: true }] },
    purpose: "Replace the field definitions for an existing collection type.",
    description: `Replace the field definitions for an existing collection type.
Use when: You want to add, change, or remove fields that a collection’s items can store.
Don't use when: You want to change values on one existing item. Use collections_entry_update.
Arguments: Read the current key and version with collections_content_type_list. Send the full field list, including fields you intend to keep.
Returns: Read contentType for the updated fields and version.
Side effects: Changes the collection definition and updates its field indexes where needed.
Fails when: The type cannot be changed, a field change is invalid, the version is stale, or you lack permission.`,
    sideEffects: MUTATES_DURABLE_STATE,
    authorization: { permission: ADMIN_COLLECTIONS_MANAGE },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["key", "fields", "expectedVersion"],
      properties: {
        key: { type: "string", pattern: IDENTIFIER_GRAMMAR_PATTERN, description: "The content type's key." },
        fields: FIELDS_SCHEMA,
        expectedVersion: EXPECTED_VERSION_SCHEMA,
      },
    },
  }),
  defineTool({
    name: "collections_content_type_deprecate",
    inputExample: { key: "books", expectedVersion: 1 },
    purpose: "Stop accepting new items for a collection type.",
    description: `Stop accepting new items for a collection type.
Use when: You want to retire a type while keeping its existing records usable.
Don't use when: You want to make a retired type active again. Use collections_content_type_reactivate.
Arguments: Get the key and current version from collections_content_type_list.
Returns: Read contentType for its retired status and new version.
Side effects: Blocks creating new items for this type. It keeps existing items and allows them to be edited.
Fails when: The type is missing or permanently shut down, the version is stale, or you lack permission.`,
    sideEffects: MUTATES_DURABLE_STATE,
    authorization: { permission: ADMIN_COLLECTIONS_MANAGE },
    inputSchema: LIFECYCLE_INPUT_SCHEMA,
  }),
  defineTool({
    name: "collections_content_type_reactivate",
    inputExample: { key: "books", expectedVersion: 1 },
    purpose: "Allow new items for a retired collection type again.",
    description: `Allow new items for a retired collection type again.
Use when: You want to resume using a type whose new entries were blocked.
Don't use when: The type was permanently shut down. Reactivation only applies to reversible retirement.
Arguments: Get the key and current version from collections_content_type_list.
Returns: Read contentType for its active status and new version.
Side effects: Reopens the type for creating new items.
Fails when: The type is missing or permanently shut down, the version is stale, or you lack permission.`,
    sideEffects: MUTATES_DURABLE_STATE,
    authorization: { permission: ADMIN_COLLECTIONS_MANAGE },
    inputSchema: LIFECYCLE_INPUT_SCHEMA,
  }),
  defineTool({
    name: "collections_content_type_tombstone",
    inputExample: { key: "books", expectedVersion: 1 },
    purpose: "Permanently shut down a retired collection type and remove its field indexes.",
    description: `Permanently shut down a retired collection type and remove its field indexes.
Use when: You have already retired a collection type and need to prevent it from ever being reactivated.
Don't use when: You only need to block new items temporarily. Use collections_content_type_deprecate.
Arguments: Read the current key and version with collections_content_type_list. The type must already be retired.
Returns: Read contentType for the terminal status and new version.
Side effects: Permanently changes the type’s status and removes its field indexes. It leaves the stored item records in place.
Fails when: The type is missing or not retired, the version is stale, or you lack permission.`,
    sideEffects: MUTATES_DURABLE_STATE,
    authorization: { permission: ADMIN_COLLECTIONS_MANAGE },
    inputSchema: LIFECYCLE_INPUT_SCHEMA,
  }),
  defineTool({
    name: COLLECTION_AVAILABILITY_TOOL,
    purpose: "Retire or reopen a collection type for new records.",
    description: `Retire or reopen a collection type for new records.
Use when: You want to stop creating items of a particular type or resume using a retired type.
Don't use when: You need to shut a retired type down permanently. Use collections_content_type_tombstone.
Arguments: Read the collection key and its version with collections_content_type_list.
Returns: Read contentType for the new status and version.
Side effects: Changes whether the type accepts new items. Existing records remain available.
Fails when: The type is missing or permanently closed, the version is stale, or you lack permission.`,
    sideEffects: MUTATES_DURABLE_STATE,
    authorization: { permission: ADMIN_COLLECTIONS_MANAGE },
    inputSchema: arg.object({ description: "A collection type and its new availability.", properties: {
      ...LIFECYCLE_INPUT_SCHEMA.properties,
      action: arg.enum({ values: collectionAvailabilityActions, description: "deprecate stops new items. reactivate lets people create items again." }),
    } }),
    inputExample: { key: "books", expectedVersion: 1, action: "deprecate" },
    metadata: {
      title: "Set collection type availability",
      actionVariants: { inputKey: "action", values: collectionAvailabilityActions },
      approval: { class: "edit", confirmation: "direct" },
      search: {
        aliases: Object.keys(collectionAvailabilityCoverage),
        keywords: "collection type retire deprecate pause block new entries reactivate reopen resume allow enable",
        queries: [
          "Stop people from adding new entries to the old collection type.",
          "Reopen this retired type so we can add new records.",
          "Change whether this collection type can accept new entries.",
        ],
      },
    },
  }),
];
