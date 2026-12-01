import type { AgentToolDefinition } from "@jini-ai/core";
/**
 * @file the Collections content-types agent-tool catalog, instantiating
 * a naming/callability convention (mirrors `features/database/agent-tools.ts`'s
 * shape for this domain).
 *
 * The read tool requires `admin.collections.read`; schema and lifecycle mutations require
 * `admin.collections.manage`. Handlers enforce these declarations at call time.
 * Cleanup tools have been retired. Any future destructive cleanup confirmation remains human-UI-only;
 * no agent tool may perform that confirmation step.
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
  {
    name: "collections_content_type_list",
    description:
      "Lists every content type registered in the workspace — active, deprecated, and tombstoned alike — with its key, label, status, version, and fields. Read-only. Call this before update_fields/deprecate/reactivate/tombstone to find a content type's key and current version.",
    sideEffects: "none",
    authorization: { permission: "admin.collections.read" },
    inputSchema: NO_INPUT_SCHEMA,
  },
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
  {
    name: "collections_content_type_define",
    description: "Registers a new operator-defined content type in the registry.",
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
        label: { type: "string", description: "Human-readable display name shown in the admin UI." },
        fields: FIELDS_SCHEMA,
      },
    },
  },
  {
    name: "collections_content_type_update_fields",
    description: "Full-replaces a content type's field schema.",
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
  },
  {
    name: "collections_content_type_deprecate",
    description: "Deprecates an active content type, blocking new entry creation only.",
    sideEffects: MUTATES_DURABLE_STATE,
    authorization: { permission: ADMIN_COLLECTIONS_MANAGE },
    inputSchema: LIFECYCLE_INPUT_SCHEMA,
  },
  {
    name: "collections_content_type_reactivate",
    description: "Reactivates a deprecated content type back to active.",
    sideEffects: MUTATES_DURABLE_STATE,
    authorization: { permission: ADMIN_COLLECTIONS_MANAGE },
    inputSchema: LIFECYCLE_INPUT_SCHEMA,
  },
  {
    name: "collections_content_type_tombstone",
    description: "Tombstones a deprecated content type and tears down its provisioned queryable-field indexes.",
    sideEffects: MUTATES_DURABLE_STATE,
    authorization: { permission: ADMIN_COLLECTIONS_MANAGE },
    inputSchema: LIFECYCLE_INPUT_SCHEMA,
  },
];
