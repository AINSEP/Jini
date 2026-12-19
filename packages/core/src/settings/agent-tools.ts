import type { AgentToolDefinition } from "../agent-tools.js";
/**
 * @file The Settings domain's agent-tool catalog, instantiating the naming/callability
 * convention every other domain catalog in this package already uses.
 *
 * Purpose:
 * A static, in-process catalog describing every agent-callable tool this domain exposes. Settings
 * is, by design, a broad key/value surface — a typical human admin screen for it is an uncurated,
 * free-text editor: the operator types ANY namespace string to load it and edits values through a
 * raw-JSON textarea, with no schema-exposing endpoint feeding a typed control. There is no fixed,
 * curated list of named settings on that surface to wire tools against.
 *
 * The original generic-write exclusion correctly observed that schema validation bounds VALUE
 * shape, not WHICH key may be targeted. The owner reversed permanent exclusion on 2026-10-01:
 * settings_set_value/settings_clear_value now address one registered workspace or caller-owned
 * user override. Explicit key policy bounds the target; privacy consent and the assistant's own
 * instructions require a HUMAN confirmation port (the agent cannot self-confirm). Hosts add
 * runtime/permission policies through the same seam. Headless protected writes fail closed.
 * Ordinary settings apply directly and remain undoable using the returned previous override.
 *
 * settings_set_ui_preference remains the fixed seven-key, caller-only display-preference surface.
 * It cannot reach consent or standing instructions; use the generic tools and a human card there.
 *
 * The broader operations remain excluded:
 * - SETTINGS_RESET clears every value in a namespace at once, an irreversible bulk operation.
 * - SETTINGS_REGISTER_DEFINITIONS can retype/rename/tombstone definitions and reinterpret values
 * platform-wide. Neither gets wired by the value-write decision.
 *
 * Reads are a different risk class and are wired: `SETTINGS_LIST_DEFINITIONS`/
 * `SETTINGS_GET_EFFECTIVE`/`SETTINGS_GET_RAW` cannot mutate anything, are gated by the same real
 * `authorize` permissions an admin UI's own reads use (including the cross-principal
 * `settings.user.read` check), and cannot surface a secret value even in principle —
 * `settings.ts`'s `validateDefinitionInput` unconditionally refuses `secret:true` at registration
 * time, so no secret setting can exist in this library's current state to leak.
 *
 * How it relates to a host:
 * A host's tool-registration layer consumes this catalog to decide which tool names an agent
 * session may even see; `authorize` enforces the actual permission checks at call time — this
 * module only declares the catalog shape, it performs no I/O and no enforcement itself.
 *
 * Architectural role:
 * `settings` domain logic. Depends only on its own sibling `agent-writable-preferences.ts` (for
 * the curated write's enum) — no I/O, no enforcement.
 * See docs/decisions/DR-003-settings-ledger-invariants.md.
 */

import { AGENT_WRITABLE_PREFERENCE_IDS, AGENT_WRITABLE_PREFERENCES } from "./agent-writable-preferences.js";

/** The side-effect class every settings write tool declares. */
const MUTATES_DURABLE_STATE = "mutates-durable-state" as const;



/**
   * JSON Schema for this tool's `input`, published to the model via `ToolDescriptor.inputSchema`
   * (a host's tool-registration layer refuses to wire any tool lacking one). Optional — the two bulk/schema
   * write entries this file documents but never wires (see file header) carry no schema at all,
   * since one is never published for a tool the model never sees.
   *
 * Optional filters narrow the caller's own (boot-wired) workspace's site-owned partition plus
 * the shared platform partition; they never select a different workspace. */
const LIST_DEFINITIONS_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [],
  properties: {
    search: { type: "string", description: "Case-insensitive text filter over the full 'namespace.key' name." },
    namespace: { type: "string", description: "Only definitions in this exact namespace." },
  },
} as const;

/** Shared by `settings_get_effective`/`settings_get_raw`: naming a DIFFERENT principal than the
 * caller requires `settings.user.read` (checked by the handler, not expressed in this schema). */
const PRINCIPAL_ID_PROPERTY = {
  type: "string",
  description:
    "Read another principal's user-layer value instead of the caller's own. Requires the settings.user.read permission when it names a principal other than the caller. Omit to read the caller's own user layer.",
} as const;

const GET_EFFECTIVE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["namespace"],
  properties: {
    namespace: { type: "string", minLength: 1, description: "The settings namespace to enumerate, e.g. 'core.presentation'." },
    principalId: PRINCIPAL_ID_PROPERTY,
  },
} as const;

const GET_RAW_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["namespace", "key"],
  properties: {
    namespace: { type: "string", minLength: 1, description: "The settings namespace the key belongs to, e.g. 'core.presentation'." },
    key: { type: "string", minLength: 1, description: "The setting key within the namespace." },
    principalId: PRINCIPAL_ID_PROPERTY,
  },
} as const;

/**
 * Input schema for `settings_set_ui_preference`.
 *
 * The `enum` on `setting` is the load-bearing part and the reason this tool is wireable at all —
 * it is what makes "which key" a schema-constrained choice rather than free text. Built from
 * {@link AGENT_WRITABLE_PREFERENCE_IDS} rather than listed here, so the published schema and the
 * handler's own allowlist check cannot disagree.
 *
 * `value` is typed only as "present". Constraining it here would mean restating seven different
 * per-key schemas that the ledger already holds and already enforces inside the write chokepoint
 * (`write-service.ts`'s `set()`), and a second copy that drifts is worse than no copy: it would
 * reject values the ledger accepts, or — far worse — describe as acceptable a shape the ledger
 * will refuse. The per-key hints below tell the model what to send; the ledger decides.
 */
const SET_UI_PREFERENCE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["setting", "value"],
  properties: {
    setting: {
      type: "string",
      enum: AGENT_WRITABLE_PREFERENCE_IDS,
      description: `The preference to set. Legal values and what each expects: ${AGENT_WRITABLE_PREFERENCES.map(
        (p) => `${p.id} — ${p.valueHint}`,
      ).join(" | ")}`,
    },
    value: {
      description:
        "The new value, matching the shape described for the chosen setting. Validated against that setting's registered schema; a mismatch is rejected and nothing is written.",
    },
  },
} as const;

/** Both generic writes target only this workspace or the caller's own user layer. */
const CLEAR_VALUE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["namespace", "key"],
  properties: {
    namespace: { type: "string", minLength: 1, description: "A registered settings namespace; call settings_list_definitions first." },
    key: { type: "string", minLength: 1, description: "A registered key inside the namespace." },
    scope: { type: "string", enum: ["workspace", "user"], default: "workspace", description: "Workspace override, or only the calling operator's own user override." },
  },
} as const;

const SET_VALUE_SCHEMA = {
  ...CLEAR_VALUE_SCHEMA,
  required: ["namespace", "key", "value"],
  properties: { ...CLEAR_VALUE_SCHEMA.properties, value: { description: "Any JSON matching the definition schema returned by settings_list_definitions." } },
} as const;

/** The catalog's three metadata/value reads; none has a side effect. */
function readAgentTools(): AgentToolDefinition[] {
  return [
    {
      name: "settings_list_definitions",
      description:
        "Lists active setting definitions visible to this workspace (platform core/theme definitions plus this workspace's own site-owned definitions), optionally filtered by search text and exact namespace: namespace, key, owner kind, scope bitmask, status, version, schema, agentWritable and confirmationRequired. Use before writing a setting. Metadata only — never a value.",
      sideEffects: "none",
      authorization: { permission: "settings.read.definitions" },
      inputSchema: LIST_DEFINITIONS_SCHEMA,
      inputExample: { search: "timezone" },
    },
    {
      name: "settings_get_effective",
      description:
        "Returns the effective (precedence-resolved: user, then workspace, then global, then default) value of every active setting registered in a namespace.",
      sideEffects: "none",
      authorization: { permission: "settings.read" },
      inputSchema: GET_EFFECTIVE_SCHEMA,
      inputExample: { namespace: "core.presentation" },
    },
    {
      name: "settings_get_raw",
      description: "Returns the per-layer raw values (global, workspace, user, default) of one setting key, unresolved by precedence.",
      sideEffects: "none",
      authorization: { permission: "settings.read.raw" },
      inputSchema: GET_RAW_SCHEMA,
      inputExample: { namespace: "core.presentation", key: "timezone" },
      usageNotes: "Use the namespace and key returned by settings_list_definitions.",
    },
  ];
}

/** The catalog's three bounded writes, each limited to the caller's own workspace or user layer. */
function boundedWriteAgentTools(): AgentToolDefinition[] {
  return [
    {
      name: "settings_set_ui_preference",
      description:
        "Sets one of the operator's own admin-UI preferences (interface language, theme, accent color, or notification sounds) and returns the stored value. Writes only to the calling operator's own user layer — it cannot target another operator, another scope, or any setting outside its fixed list. Use settings_get_effective to read current values first.",
      sideEffects: MUTATES_DURABLE_STATE,
      // The narrowest write grant in the system, and it is what this tool derives BECAUSE it never
      // names a target principal (`write-service.ts`'s `deriveRequiredPermission`). Declared here
      // to match; the handler does not pass this string, it lets the chokepoint derive it, so the
      // two cannot drift into a state where this file advertises a check that is not the one run.
      authorization: { permission: "settings.user.self.write" },
      inputSchema: SET_UI_PREFERENCE_SCHEMA,
      inputExample: { setting: "core.appearance.theme", value: "dark" },
    },
    {
      name: "settings_set_value",
      description: "Sets one registered setting at workspace scope (default) or the caller's own user scope. Call settings_list_definitions for valid keys, schemas, scopes and confirmation policy. Returns {key, scope, previous, value, revisionSeq}; previous is the old override, or null if absent. Privacy, instructions and host-protected assistant settings need a human confirmation card; the agent cannot confirm itself. Rejects unknown/tombstoned keys, disallowed scopes, invalid values and missing permissions. Cannot write globally, target another operator, reset a namespace or change definitions.",
      sideEffects: MUTATES_DURABLE_STATE,
      authorization: { permission: "settings.workspace.write" },
      inputSchema: SET_VALUE_SCHEMA,
      inputExample: { namespace: "core.presentation", key: "timezone", scope: "user", value: "UTC" },
      usageNotes: "Use a writable key and value shape from settings_list_definitions.",
    },
    {
      name: "settings_clear_value",
      description: "Clears one setting override at workspace scope (default) or the caller's own user scope so the next layer/default applies. Use to put one setting back to its inherited value; not to reset a namespace or delete a definition. Returns {key, scope, previous, effective}; restore a non-null previous override with settings_set_value. Protected assistant settings require a human confirmation card. Rejects unknown/tombstoned keys, disallowed scopes and missing permissions; cannot target global or another operator's layer.",
      sideEffects: MUTATES_DURABLE_STATE,
      authorization: { permission: "settings.workspace.write" },
      inputSchema: CLEAR_VALUE_SCHEMA,
      inputExample: { namespace: "core.presentation", key: "timezone", scope: "user" },
      usageNotes: "Use a registered key. Clearing removes the override and restores the inherited value.",
    },
  ];
}

/** Documented but never wired: the bulk reset and the schema-level definition change. */
function excludedAgentTools(): AgentToolDefinition[] {
  return [
    {
      // EXCLUDED BY DESIGN, never wired: see this file's header. Bulk variant of a single-value clear —
      // clears every value in an operator-named namespace at a scope in one call, irreversible.
      name: "settings_reset",
      description: "Resets every setting in a namespace to defaults at a scope. NEVER agent-callable — see file header.",
      sideEffects: MUTATES_DURABLE_STATE,
      authorization: { permission: "settings.reset.workspace" },
    },
    {
      // EXCLUDED BY DESIGN, never wired: see this file's header. Schema-level, not value-level —
      // can rename/retype/deprecate/tombstone the definition a key resolves through, changing how
      // every existing stored value for that key is interpreted platform-wide.
      name: "settings_register_definitions",
      description: "Registers, renames, retypes, deprecates, or tombstones setting definitions. NEVER agent-callable — see file header.",
      sideEffects: MUTATES_DURABLE_STATE,
      authorization: { permission: "settings.definitions.manage" },
    },
  ];
}

/**
 * The Settings domain's fixed agent-tool catalog — three reads, three bounded writes, and two bulk/schema writes documented but never
 * wired. See file header.
 *
 * @complexity O(1) — a fixed, statically-defined list.
 * @overallScore 100
 */
export function getSettingsAgentToolCatalog(): AgentToolDefinition[] {
  return [...readAgentTools(), ...boundedWriteAgentTools(), ...excludedAgentTools()];
}
