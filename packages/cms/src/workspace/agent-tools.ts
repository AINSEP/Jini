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

function unwiredWorkspaceTools(): AgentToolDefinition[] {
  return [
    {
      // EXCLUDED BY DESIGN, never wired: see this file's header. Inserts a row no other route can
      // ever address (every workspace route resolves strictly against the boot-wired
      // `workspaceId`), so wiring this would only let an agent mint permanently orphaned rows.
      name: "workspace_create",
      purpose: "Catalog-only placeholder for creating a workspace row; excluded from agent wiring in v1.",
      description: `Declares the workspace creation operation in the catalog; deliberately excluded and never wired for agent invocation in v1 because hosts address a single boot-wired workspace.
Use when: Never callable by an agent in v1; only present as an explicitly excluded catalog entry.
Don't use when: Reading or renaming the existing workspace (use workspace_get, workspace_list, or workspace_update).
Arguments: None; this entry declares no inputSchema and is never registered as a callable tool.
Returns: Never executes in v1 (listed in UNWIRED_WORKSPACE_TOOL_IDS).
Side effects: None; unwired and cannot mutate state through the agent runtime.
Fails when: Any attempt to wire or invoke it is refused because it is excluded in UNWIRED_WORKSPACE_TOOL_IDS and has no derived risk or handler.`,
      metadata: {
        search: {
          keywords: "create workspace new workspace add workspace",
          queries: [
            "Can I create a second workspace?",
            "Add a new workspace to this installation.",
          ],
        },
      },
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
      purpose: "Catalog-only placeholder for deleting a workspace row; excluded from agent wiring in v1.",
      description: `Declares the workspace deletion operation in the catalog; deliberately excluded and never wired for agent invocation in v1 because deleting the sole addressable workspace is irreversible.
Use when: Never callable by an agent in v1; only present as an explicitly excluded catalog entry.
Don't use when: Reading or renaming the existing workspace (use workspace_get, workspace_list, or workspace_update).
Arguments: None; this entry declares no inputSchema and is never registered as a callable tool.
Returns: Never executes in v1 (listed in UNWIRED_WORKSPACE_TOOL_IDS).
Side effects: None; unwired and cannot delete state through the agent runtime.
Fails when: Any attempt to wire or invoke it is refused because it is excluded in UNWIRED_WORKSPACE_TOOL_IDS and has no derived risk or handler.`,
      metadata: {
        search: {
          keywords: "delete workspace remove workspace destroy workspace",
          queries: [
            "Can I delete this workspace?",
            "Remove the current workspace permanently.",
          ],
        },
      },
      sideEffects: "mutates-durable-state",
      authorization: { permission: "workspace.manage" },
    },
  ];
}

const WORKSPACE_GET_DESCRIPTION = `Reads the current boot-wired workspace record, including its name, slug, id, creation time, and version.
Use when: Inspecting the current workspace's details or reading expectedVersion before calling workspace_update.
Don't use when: Renaming the workspace or changing its slug (use workspace_update), or listing available workspaces (use workspace_list).
Arguments: Optional workspaceId — omit it to read the current workspace; if supplied, it must match the boot-wired workspace id (v1 exposes only one workspace).
Returns: {workspace} containing the current WorkspaceRecord (id, name, slug, createdAt, version, and stored fields).
Side effects: None; read-only.
Fails when: Caller lacks workspace.manage (ForbiddenError), workspaceId names another workspace or input is invalid (ToolInputError), or the workspace row is missing (WorkspaceNotFoundError).`;

const WORKSPACE_UPDATE_DESCRIPTION = `Updates the name and/or URL slug of the current boot-wired workspace using optimistic concurrency.
Use when: Renaming the workspace or changing its slug without creating a new workspace.
Don't use when: Only checking the current workspace's name, slug, or version (use workspace_get).
Arguments: Pass expectedVersion (required integer from workspace_get) and at least one of name (new workspace name) or slug (lowercase letters, numbers, and dashes only).
Returns: {workspace} containing the updated WorkspaceRecord with its incremented version.
Side effects: Persists the updated name and/or slug and increments version; preserves id, createdAt, and all related records.
Fails when: Caller lacks workspace.manage (ForbiddenError), expectedVersion is missing or invalid (ToolInputError), supplied name or slug has the wrong type (ToolInputError), neither name nor slug is provided or either fails validation (WorkspaceValidationError), the workspace is missing (WorkspaceNotFoundError), the slug collides with another workspace (WorkspaceConflictError), or expectedVersion is stale (VERSION_CONFLICT).`;

const WORKSPACE_LIST_DESCRIPTION = `Lists the workspace available to the current session as a single-element array in v1.
Use when: Discovering which workspace is addressable in this installation before reading or updating it.
Don't use when: Reading the single workspace record directly (use workspace_get) or renaming it (use workspace_update).
Arguments: None; pass an empty object or omit arguments.
Returns: {workspaces} containing an array with the single current WorkspaceRecord.
Side effects: None; read-only and does not switch workspaces.
Fails when: Caller lacks workspace.manage (ForbiddenError), unexpected arguments are supplied (ToolInputError), or the workspace row is missing (WorkspaceNotFoundError).`;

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
      purpose: "Read the current workspace’s id, name, slug, timestamps, and concurrency version.",
      description: WORKSPACE_GET_DESCRIPTION,
      metadata: {
        search: {
          keywords: "workspace details get info version slug site name title settings about",
          queries: [
            "What is the name and slug of our current workspace?",
            "Check the current workspace details before renaming it.",
            "What's our workspace's name and id?",
            "Can you show me when this workspace was created?",
            "What's our current workspace slug?",
            "I want basic info about our own workspace.",
            "Show this workspace's id, slug and current version.",
          ],
        },
      },
      sideEffects: "none",
      authorization: { permission: "workspace.manage" },
      inputSchema: WORKSPACE_GET_SCHEMA,
    }),
    defineTool({
      name: "workspace_update",
      inputExample: { expectedVersion: 1, name: "Example Studio" },
      purpose: "Rename the current workspace or update its URL slug with optimistic concurrency.",
      description: WORKSPACE_UPDATE_DESCRIPTION,
      metadata: {
        search: {
          keywords: "rename workspace update slug change name site title settings brand my",
          queries: [
            "Rename our workspace to Example Studio.",
            "Change the URL slug for this workspace.",
            "Can you rename our workspace?",
            "How do I change the workspace's URL slug?",
            "Will renaming the workspace affect anything else?",
            "Can I update just the name and leave the slug alone?",
            "How do I change our site's workspace name?",
            "Update the name of the current workspace.",
          ],
        },
      },
      sideEffects: "mutates-durable-state",
      authorization: { permission: "workspace.manage" },
      inputSchema: UPDATE_WORKSPACE_SCHEMA,
    }),
    ...unwiredWorkspaceTools(),
    defineTool({
      name: "workspace_list",
      inputExample: {},
      purpose: "List the boot-addressable workspace available to the current session.",
      description: WORKSPACE_LIST_DESCRIPTION,
      metadata: {
        search: {
          keywords: "list workspaces available show workspace current site id name slug",
          queries: [
            "Which workspaces are available in this session?",
            "List the workspaces I can access right now.",
            "Which workspace is this session connected to?",
            "List the workspaces I can access from here.",
            "Is another workspace available to switch to?",
            "Show me the list of workspaces here.",
          ],
        },
      },
      sideEffects: "none",
      authorization: { permission: "workspace.manage" },
      inputSchema: NO_INPUT_SCHEMA,
    }),
  ];
}
