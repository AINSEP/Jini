import { defineTool } from "@jini-ai/core";
import type { AgentToolDefinition } from "@jini-ai/core";
/**
 * @file The Workspace domain's agent-tool catalog, instantiating this package's shared
 * naming/callability convention (the same shape every other domain catalog in this package
 * already uses).
 *
 * Purpose:
 * A static, in-process catalog describing every agent-callable tool this domain exposes and the
 * permission each one carries. This is the highest-stakes domain wired so far: a host's
 * `workspaceId` is fixed at process composition (a v1 install always has exactly one addressable
 * workspace row), so `create`/`delete` are deliberately excluded
 * outright rather than treated as ordinary CRUD:
 * - `CREATE_WORKSPACE` inserts a row no route can ever address afterwards (every other workspace
 * route resolves strictly against the boot-wired `workspaceId`, never a caller-supplied id)
 * — wiring it would let an agent mint permanently orphaned, unreferenceable rows with no
 * corresponding read/delete path back to them. Zero utility, non-zero clutter/spam surface.
 * - `DELETE_WORKSPACE` is -guarded to always refuse in v1 (there is only ever one row), but
 * the moment that guard's precondition changes (a second addressable workspace exists), the same
 * tool becomes a lever that can remove the only workspace scope a request can reach — whole-scope,
 * no per-domain undo, the same blast-radius class as a forward database migration or a backup
 * restore. Excluded by design, mirroring those two.
 * `UPDATE_WORKSPACE` is the one write kept: a narrow rename of `name`/`slug` on the single existing,
 * already-addressable workspace, no cascading effects (`id`/`createdAt` immutable by convention —
 * see `update.ts`), the same risk class as `identity_role_rename`.
 *
 * How it relates to the package:
 * A host's server-side tool filter consumes this catalog to decide which tool names an
 * agent session may even see; `authorize` (the single-evaluator rule below) enforces the actual
 * permission checks at call time — this module only declares the catalog shape, it performs no
 * I/O and no enforcement itself.
 *
 * Architectural role:
 * `workspace` domain logic. No dependencies.
 * See docs/decisions/DR-007-workspace-and-owner-floors.md.
 *
 *
   * JSON Schema for this tool's `input`, published to the model via `ToolDescriptor.inputSchema`
   * by whichever host layer wires these tools (any such layer should refuse to wire a tool lacking
   * one). Optional, matching this package's other domain catalogs — the two entries this dispatch
   * leaves unwired (see file header) carry no schema at all, since one is never published for a
   * tool the model never sees.
   *
   * Deliberately not widened to `| undefined` (unlike most optional fields in this port) — this
   * type flows into `@jini-ai/core`'s `registration-kit.ts`'s `AgentToolDefinition`, which declares both
   * this field and `actorClassRule` above without `| undefined`. Widening only this catalog's copy
   * would make it structurally incompatible with that shared interface under
   * `exactOptionalPropertyTypes`, the same reason `navigation`'s and `identity`'s catalogs leave
   * these two fields alone.
   *
 * `workspace_get` takes at most the caller's own boot-wired workspace id; it always reports that
 * workspace, and any other id is refused (v1 has exactly one addressable workspace). */
const WORKSPACE_GET_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: { workspaceId: { type: "string", minLength: 1, description: "The current workspace id; v1 cannot address another workspace." } },
} as const;

/** `workspace_list` takes no arguments: it lists only the boot-addressable workspace, never other rows. */
const NO_INPUT_SCHEMA = { type: "object", additionalProperties: false, properties: {} } as const;

/** `workspace_update`'s input — mirrors `update.ts`'s `UpdateWorkspaceInput` minus `id` (the tool
 * always targets the caller's own boot-wired workspace, exactly like an admin route's
 * `:workspaceId` path param, which is checked against the host's own `workspaceId` and never
 * trusted otherwise). At least one of `name`/`slug` must be present — enforced by `updateWorkspace`
 * itself (`WorkspaceValidationError` on an empty update), not expressible in this package's
 * plain-JSON-Schema-subset convention (no domain catalog uses `anyOf`/`oneOf` today). */
const UPDATE_WORKSPACE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["expectedVersion"],
  properties: {
    expectedVersion: { type: "integer", minimum: 0, description: "The record's version from workspace_get. Required." },
    name: { type: "string", description: "New workspace name. Omit to leave unchanged. At least one of name/slug is required." },
    slug: {
      type: "string",
      description: "New workspace slug (lowercase letters, numbers, dashes only). Omit to leave unchanged. At least one of name/slug is required.",
    },
  },
} as const;

/**
 * The Workspace domain's fixed agent-tool catalog, including the list of boot-addressable
 * workspaces (one in v1).
 *
 * @complexity O(1) — a fixed, statically-defined list.
 * @overallScore 100
 * @example getWorkspaceAgentToolCatalog({}, {})
 */
export function getWorkspaceAgentToolCatalog(_required: Record<string, never> = {}, _optional: Record<string, never> = {}): AgentToolDefinition[] {
  return [
    defineTool({
      name: "workspace_get",
      inputExample: {},
      purpose: "Read the details and current version of your workspace.",
      description: [
        "Read the details and current version of your workspace.",
        "Use when: You need its name, slug, id, creation time, or version before updating it.",
        "Don't use when: You want to rename the workspace. Use workspace_update.",
        "Arguments: Usually omit the id. If supplied, it must be the current workspace id.",
        "Returns: The current workspace record and version.",
        "Side effects: Reads the record without changing it.",
        "Fails when: The id is for another workspace, access is denied, or the record is unavailable.",
      ].join("\n"),
      sideEffects: "none",
      authorization: { permission: "workspace.manage" },
      inputSchema: WORKSPACE_GET_SCHEMA,
    }),
    defineTool({
      name: "workspace_update",
      inputExample: { expectedVersion: 1, name: "Example Studio" },
      purpose: "Change the name or URL slug of the current workspace.",
      description: [
        "Change the name or URL slug of the current workspace.",
        "Use when: You want to rename the workspace without creating a new one.",
        "Don't use when: You only need to check the current name. Use workspace_get.",
        "Arguments: Read expectedVersion with workspace_get and provide at least one new value.",
        "Returns: The updated workspace record and version.",
        "Side effects: Updates the supplied name or slug. The id, creation time, and related records are preserved.",
        "Fails when: The version changed, a new value is invalid, or access is denied.",
      ].join("\n"),
      sideEffects: "mutates-durable-state",
      authorization: { permission: "workspace.manage" },
      inputSchema: UPDATE_WORKSPACE_SCHEMA,
    }),
    {
      // EXCLUDED BY DESIGN, never wired: see this file's header. Inserts a row no other route can
      // ever address (every workspace route resolves strictly against the boot-wired
      // `workspaceId`), so wiring this would only let an agent mint permanently orphaned rows.
      name: "workspace_create",
      description: "Creates a new workspace row. NEVER agent-callable — see file header.",
      sideEffects: "mutates-durable-state",
      authorization: { permission: "workspace.manage" },
    },
    {
      // EXCLUDED BY DESIGN, never wired: see this file's header. -guarded to always refuse. See docs/decisions/DR-007-workspace-and-owner-floors.md.
      // today (v1 has exactly one workspace row), but the lever itself removes the only addressable
      // workspace scope the moment that guard's precondition ever changes — whole-scope,
      // irreversible, no per-domain undo. Same exclusion class as a forward database migration or a
      // backup restore.
      name: "workspace_delete",
      description: "Deletes a workspace row. NEVER agent-callable — see file header.",
      sideEffects: "mutates-durable-state",
      authorization: { permission: "workspace.manage" },
    },
    defineTool({
      name: "workspace_list",
      inputExample: {},
      purpose: "List the workspace available to the current session.",
      description: [
        "List the workspace available to the current session.",
        "Use when: You need to find which workspace is available before reading or changing it.",
        "Don't use when: You need its full details and version. Use workspace_get.",
        "Arguments: No arguments are required.",
        "Returns: A workspaces list containing the one workspace this installation exposes.",
        "Side effects: Reads workspace availability without switching workspaces.",
        "Fails when: The workspace is unavailable or you lack permission to view it.",
      ].join("\n"),
      sideEffects: "none",
      authorization: { permission: "workspace.manage" },
      inputSchema: NO_INPUT_SCHEMA,
    }),
  ];
}
