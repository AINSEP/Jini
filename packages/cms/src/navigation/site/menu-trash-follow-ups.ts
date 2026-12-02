import { buildNavigationEvent } from "../event.js";
// The local trash fork was removed; @jini-ai/cms/trash owns the shared adapter/hooks.
import type { Clock as ClockPort, IdGenerator as IdGeneratorPort, UUID } from "@jini-ai/core/primitives";
import type { OutboxPort } from "@jini-ai/core/contracts/events";
import type { NavMenuEntry } from "../index.js";

/**
 * @file Menu-flavored trash follow-up hooks (T5, plan §3): emits the same
 * `navigation.menu.updated`/`navigation.menu.deleted` events Jini's own `deleteMenu` emits, so a
 * menu moved through the generic trash pipeline is indistinguishable, downstream, from one deleted
 * the old way.
 *
 * The hooks fire with only `{workspaceId, entityId, at}`-shaped payloads — no `slug` — but the
 * outbox event payload needs one. The trap: by `afterHide`/`beforePurge` time the row's `status` is
 * already `'trash'`, so the now-filtered `findById` (see the host's SQLite menu repo) returns `null` and can't
 * supply it — hence `findByIdIncludingTrashed` for both. `afterUnhide` is the one hook where a
 * normal `findById` works: the row is live again by the time it fires.
 */

/** The exact slice `SqliteMenuRepo` (real) and the hermetic in-memory composition twin both satisfy
 *  structurally — this file names no concrete adapter. */
export interface MenuTrashLookup {
  findById(required: { workspaceId: UUID; id: UUID }): Promise<NavMenuEntry | null>;
  findByIdIncludingTrashed(required: { workspaceId: UUID; id: UUID }): Promise<NavMenuEntry | null>;
}

export interface MenuTrashFollowUpDeps {
  menuRepo: MenuTrashLookup;
  outbox: OutboxPort;
  idGen: IdGeneratorPort;
  clock: ClockPort;
}

/** `@jini-ai/cms/trash`'s `TrashFollowUpHooks` shape, declared structurally — no
 *  import of the host's trash feature (domains never import from trash), composed at
 *  the host's composition deps. */
export interface MenuTrashFollowUpHooks {
  afterHide?(required: { workspaceId: string; entityId: string; at: string }): Promise<void>;
  afterUnhide?(required: {
    workspaceId: string;
    entityId: string;
    priorMarker: string;
    at: string;
  }): Promise<void>;
  beforePurge?(required: { workspaceId: string; entityId: string }): Promise<unknown>;
  afterPurge?(required: { workspaceId: string; entityId: string; priorState: unknown }): Promise<void>;
}

/**
 * Builds the `TrashFollowUpHooks` for `menu`. Wiring point for the host composition roots'
 * `trashFollowUpHooks.set("menu", ...)` (composition lock).
 * @complexity O(1) per hook: one lookup, at most one outbox enqueue.
 */
export function buildMenuTrashFollowUpHooks(deps: MenuTrashFollowUpDeps): MenuTrashFollowUpHooks {
  return {
    afterHide: async ({ workspaceId, entityId }) => {
      const menu = await deps.menuRepo.findByIdIncludingTrashed({ workspaceId, id: entityId });
      if (menu) await deps.outbox.enqueue(buildNavigationEvent({ deps, name: "navigation.menu.updated", workspaceId, aggregateId: menu.id, payload: { menuId: menu.id, slug: menu.slug } }));
    },
    afterUnhide: async ({ workspaceId, entityId }) => {
      const menu = await deps.menuRepo.findById({ workspaceId, id: entityId });
      if (menu) await deps.outbox.enqueue(buildNavigationEvent({ deps, name: "navigation.menu.updated", workspaceId, aggregateId: menu.id, payload: { menuId: menu.id, slug: menu.slug } }));
    },
    beforePurge: ({ workspaceId, entityId }) => deps.menuRepo.findByIdIncludingTrashed({ workspaceId, id: entityId }),
    afterPurge: async ({ workspaceId, priorState }) => {
      const menu = priorState as NavMenuEntry | null;
      if (menu) await deps.outbox.enqueue(buildNavigationEvent({ deps, name: "navigation.menu.deleted", workspaceId, aggregateId: menu.id, payload: { menuId: menu.id, slug: menu.slug } }));
    },
  };
}
