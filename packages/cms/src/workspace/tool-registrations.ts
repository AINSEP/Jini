import type { WorkspaceLifecycleEvents } from "./lifecycle-events.js";
/**
 * @file Workspace's half of the cross-domain agent-tool wiring split: maps the wireable subset of
 * `agent-tools.ts`'s five catalog entries onto the current-workspace reads and the narrow rename
 * write, as `ToolRegistration`s.
 *
 * Risk framing: this is the highest-stakes domain wired so far — `create` and `delete` are
 * deliberately excluded, each with its reason recorded on {@link UNWIRED_WORKSPACE_TOOL_IDS}; see
 * `./agent-tools.ts`'s own file header for the full reasoning. Only a plain rename (`update`) is
 * wired, alongside a read.
 *
 * Authorization shape: neither `updateWorkspace` (`update.ts`) nor a direct `workspaceRepo.findById`
 * read calls `authorize()` internally — a host's admin routes gate inline — so both handlers here
 * call the kit's `requireToolPermission` themselves, mirroring those routes' identical
 * `workspace.manage` check.
 */
import type { AuthorizeFn } from "@jini-ai/core/contracts/events";
import { requireExpectedVersion } from "@jini-ai/core/optimistic-concurrency";
import { buildDomainRegistrations, indexCatalogById, optionalString, requireInputRecord, requireNoInput, requireString, ToolInputError, type AgentToolSideEffect, type DerivedRiskByToolId, type ToolExecutionContext, type ToolHandler, type ToolRegistration } from "@jini-ai/core";
import { adaptLegacyAuthorize, requireToolPermission } from "@jini-ai/core/tool-permissions";
import { getWorkspaceAgentToolCatalog } from "./agent-tools.js";
import { updateWorkspace } from "./update.js";
import { WorkspaceNotFoundError, type WorkspaceRecord, type WorkspaceRepoPort } from "./create.js";

const CATALOG_BY_ID = indexCatalogById({ catalog: getWorkspaceAgentToolCatalog() });

/**
 * The exact slice of a host's route-deps bag Workspace's tool handlers read. Declared structurally
 * (rather than importing any host's `RouteDeps`) so this module carries no back-edge into a
 * composition root. A host satisfies this structurally by passing its existing deps object;
 * hosts bind the declared repository and authorization ports.
 */
export interface WorkspaceToolDeps {
  authorize: AuthorizeFn;
  workspaceId: string;
  workspaceRepo: WorkspaceRepoPort;
  workspaceLifecycleEvents?: WorkspaceLifecycleEvents | undefined;
}

/**
 * This wiring layer's OWN risk classification, authored from what each handler below actually
 * calls. See `DerivedRiskByToolId` in the kit for why it is independent of the catalog's own
 * `sideEffects` declaration — and note that the two excluded tools appear NOWHERE here, which is
 * itself the strongest of the guards: an unclassified id cannot be wired at all.
 */
export const workspaceDerivedRisk: ReadonlyMap<string, AgentToolSideEffect> = new Map<string, AgentToolSideEffect>([
  // -> routeDeps.workspaceRepo.findById(): one read, no domain function of its own (mirrors a
  //    host's own admin workspace-get route making the same direct repo call).
  ["workspace_get", "none"],
  // -> updateWorkspace (update.ts) -> repo.findById + repo.findBySlug + repo.update: validates,
  //    checks slug uniqueness excluding the row itself, writes. No domain event enqueued (matches
  // update.ts's own header: doesn't ask for one). See docs/decisions/DR-007-workspace-and-owner-floors.md.
  ["workspace_update", "mutates-durable-state"],
  // -> the same permission-gated read as workspace_get, projected as a one-element list: v1 lists
  //    only the boot-addressable workspace and never calls workspaceRepo.list().
  ["workspace_list", "none"],
]);

/** Workspace catalog entries this pass does not wire, and why — see `./agent-tools.ts`'s own per-entry comments for the full reasoning. */
const UNWIRED_WORKSPACE_TOOL_IDS: ReadonlySet<string> = new Set([
  // EXCLUDED BY DESIGN: inserts a row no other route can ever address (every workspace route
  // resolves strictly against the boot-wired `workspaceId`) — zero utility, non-zero
  // orphaned-row/clutter surface.
  "workspace_create",
  // EXCLUDED BY DESIGN: -guarded to always refuse today, but the lever removes the only. See docs/decisions/DR-007-workspace-and-owner-floors.md.
  // addressable workspace scope the moment that guard's precondition ever changes — whole-scope,
  // no per-domain undo, same exclusion class as a forward database migration or a backup restore.
  "workspace_delete",
]);

/**
 * The one current-workspace read every read tool shares: checks `workspace.manage`,
 * then reads the boot-wired row. Only the missing-row refusal becomes the domain's
 * `WorkspaceNotFoundError`, so arbitrary repository errors keep the transport's redaction.
 */
async function readCurrentWorkspace({ routeDeps, principalId }: { routeDeps: WorkspaceToolDeps; principalId: string }): Promise<{ workspace: WorkspaceRecord }> {
  await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: routeDeps.authorize }), workspaceId: routeDeps.workspaceId, principalId, permission: "workspace.manage" }, { entityType: "workspace" });

  const workspace = await routeDeps.workspaceRepo.findById({ id: routeDeps.workspaceId });
  if (!workspace) {
    // Defensive: the boot-wired workspaceId always resolves to a real row by construction.
    // Not an expected runtime path.
    throw new WorkspaceNotFoundError({ message: `workspace '${routeDeps.workspaceId}' was not found` });
  }
  return { workspace };
}

/**
 * `workspace_get`: with no `workspaceId` it is the plain current read; with one, it reads first
 * (so a denial or a missing row still wins) and then refuses any id but the boot-wired one.
 */
async function getWorkspace({ routeDeps, ctx }: { routeDeps: WorkspaceToolDeps; ctx: ToolExecutionContext }): Promise<{ workspace: WorkspaceRecord }> {
  if (ctx.input === undefined) return readCurrentWorkspace({ routeDeps, principalId: ctx.principal.id });
  const input = requireInputRecord({ input: ctx.input });
  if (input.workspaceId === undefined) {
    requireNoInput({ input: ctx.input });
    return readCurrentWorkspace({ routeDeps, principalId: ctx.principal.id });
  }
  const workspaceId = requireString({ input, key: "workspaceId" });
  const result = await readCurrentWorkspace({ routeDeps, principalId: ctx.principal.id });
  if (workspaceId !== routeDeps.workspaceId) throw new ToolInputError({ message: `workspace '${workspaceId}' is not addressable — only '${routeDeps.workspaceId}' is available in this server` });
  return result;
}

export function buildWorkspaceRegistrations(routeDeps: WorkspaceToolDeps, optional: { readToolId?: string } = {}): ToolRegistration[] {
  const handlers: Record<string, ToolHandler> = {
    workspace_get: async (ctx) => getWorkspace({ routeDeps, ctx }),

    workspace_update: async (ctx) => {
      const input = requireInputRecord({ input: ctx.input });
      await requireToolPermission({ authorize: adaptLegacyAuthorize({ authorize: routeDeps.authorize }), workspaceId: routeDeps.workspaceId, principalId: ctx.principal.id, permission: "workspace.manage" }, { entityType: "workspace" });
      const expectedVersion = requireExpectedVersion({ value: input.expectedVersion, readToolId: optional.readToolId ?? "workspace_get" });

      // WorkspaceValidationError/WorkspaceConflictError/WorkspaceNotFoundError (all real `Error`
      // subclasses, see `create.ts`) propagate as-is — a `ToolExecutor` treats any thrown error as
      // a failed execution, matching every other domain's handler convention of not rewrapping
      // typed domain errors before letting them surface.
      ctx.signal.throwIfAborted();
      const { workspace } = await updateWorkspace({
        deps: { repo: routeDeps.workspaceRepo, lifecycleEvents: routeDeps.workspaceLifecycleEvents },
        input: {
          id: routeDeps.workspaceId,
          name: optionalString({ input, key: "name" }),
          slug: optionalString({ input, key: "slug" }),
        },
      }, { expectedVersion });
      return { workspace };
    },

    workspace_list: async (ctx) => {
      requireNoInput({ input: ctx.input });
      const { workspace } = await readCurrentWorkspace({ routeDeps, principalId: ctx.principal.id });
      return { workspaces: [workspace] };
    },
  };

  return buildDomainRegistrations({
    domain: "workspace",
    catalogModule: "workspace/agent-tools.ts",
    catalog: CATALOG_BY_ID,
    handlers,
    derivedRisk: workspaceDerivedRisk,
  }, { unwiredToolIds: UNWIRED_WORKSPACE_TOOL_IDS });
}
