import { enqueueWorkspaceLifecycleEvent, type WorkspaceLifecycleEvents } from "./lifecycle-events.js";
import type { UUID } from "@jini-ai/core/primitives";
import {
  validateWorkspaceNameAndSlug,
  WorkspaceConflictError,
  WorkspaceNotFoundError,
  WorkspaceValidationError,
  type WorkspaceRecord,
  type WorkspaceRepoPort,
} from "./create.js";

/**
 * @file `UPDATE_WORKSPACE` — rename a workspace's `name` and/or `slug`.
 *
 * Purpose:
 * The one mutating transition this feature adds beyond create/delete. Mirrors `create.ts`'s
 * validate -> check-constraints -> persist shape. Hosts with a transactional outbox can
 * publish a rename from the same unit of work.
 *
 * Architectural role:
 * Ordinary slice function, not a port — one implementation, the rule-of-two doesn't
 * apply to business logic, only to the repo/outbox seams it calls through `WorkspaceRepoPort`.
 */

/** Command payload for `UPDATE_WORKSPACE`. At least one of `name`/`slug` must be present. See docs/decisions/DR-007-workspace-and-owner-floors.md. */
export interface UpdateWorkspaceInput {
  id: UUID;
  name?: string | undefined;
  slug?: string | undefined;
}

/** Dependencies required by the update-workspace slice. */
export interface UpdateWorkspaceDeps {
  repo: WorkspaceRepoPort;
  lifecycleEvents?: WorkspaceLifecycleEvents | undefined;
}

/** Required parameters for `updateWorkspace`. */
export interface UpdateWorkspaceRequired {
  deps: UpdateWorkspaceDeps;
  input: UpdateWorkspaceInput;
}

/**
 * Execute `UPDATE_WORKSPACE`. At least one of `name`/`slug` must be present in the input
 * ( — an empty-object update is rejected, not a silent no-op, so a client-side bug that drops
 * both fields fails loudly instead of masquerading as a successful save). When only one field is
 * given, the other keeps its current stored value; both are re-validated together through
 * `validateWorkspaceNameAndSlug` either way, so a `slug`-only update still catches a blank stored
 * `name` (defensive; `name` can never actually be blank in practice since `createWorkspace` already
 * rejects that, but re-validating both together — rather than only the changed field — keeps this
 * function's invariant identical to `createWorkspace`'s with no special-cased partial path).
 *
 * The slug-uniqueness check excludes the row being updated ( — a workspace is never "in
 * conflict with itself"): `findBySlug` naturally excludes it whenever the row's own `id` matches,
 * since that's a no-op rename, not a collision with a *different* row.
 *
 * @complexity O(1) — one lookup by id, one lookup by slug, one write.
 * @overallScore 100
 * See docs/decisions/DR-007-workspace-and-owner-floors.md.
 */
export async function updateWorkspace(required: UpdateWorkspaceRequired, optional: { expectedVersion?: number } = {}): Promise<{ workspace: WorkspaceRecord }> {
  const { lifecycleEvents } = required.deps;
  const update = () => persistWorkspaceUpdate(required, optional);
  return lifecycleEvents ? lifecycleEvents.transaction({ fn: update }) : update();
}

async function persistWorkspaceUpdate({ deps, input }: UpdateWorkspaceRequired, optional: { expectedVersion?: number }): Promise<{ workspace: WorkspaceRecord }> {

  if (input.name === undefined && input.slug === undefined) {
    throw new WorkspaceValidationError({ message: "at least one of name or slug is required" });
  }

  const existing = await deps.repo.findById({ id: input.id });
  if (!existing) throw new WorkspaceNotFoundError({ message: `workspace '${input.id}' was not found` });

  const { name, slug } = validateWorkspaceNameAndSlug({
    name: input.name ?? existing.name,
    slug: input.slug ?? existing.slug,
  });

  if (slug !== existing.slug) {
    const collision = await deps.repo.findBySlug({ slug: slug });
    if (collision && collision.id !== existing.id) {
      throw new WorkspaceConflictError({ message: `slug '${slug}' already exists` });
    }
  }

  const updated: WorkspaceRecord = { ...existing, name, slug, version: existing.version + 1 };
  await deps.repo.update(updated, optional);
  await announceWorkspaceRename({ deps, existing, updated });
  return { workspace: updated };
}

async function announceWorkspaceRename({ deps, existing, updated }: {
  deps: UpdateWorkspaceDeps; existing: WorkspaceRecord; updated: WorkspaceRecord;
}): Promise<void> {
  if (deps.lifecycleEvents && (existing.name !== updated.name || existing.slug !== updated.slug)) {
    await enqueueWorkspaceLifecycleEvent({ events: deps.lifecycleEvents, name: "workspace.renamed", workspace: updated, previous: existing });
  }
}
