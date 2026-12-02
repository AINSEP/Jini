/**
 * @file Permission catalog and domain events for the
 * `navigation` library.
 *
 * All mutation runs through the command gateway (`core/commands`) so
 * menus inherit the single write chokepoint, same-transaction revisions,
 * `pluginId`/actor attribution, and revert — no bespoke write path. Handler bodies
 * live in `navigation/menu-service.ts`, outside this catalog.
 *
 * INTERFACES + DATA CATALOGS ONLY. No feature logic.
 */
import type { UUID } from "@jini-ai/core/primitives";

// ---------------------------------------------------------------------------
// Permission catalog (flat dotted strings, code-side registered)
// ---------------------------------------------------------------------------

/**
 * The `admin.menus.*` permission strings (renamed
 * from the flat `navigation.manage` to the frozen `admin.<section>.<action>`
 * convention, and split by action so force-purge no longer shares a
 * permission with ordinary edits). `assign` is split from `update` because
 * changing where a menu appears on the live site is higher-trust than
 * editing an item label (mirrors the media library's `media.delete.force` /
 * `media.upload_svg` splits); `delete.force` is split from `delete` for the
 * same reason. The legacy `navigation.manage` string
 * stays registered (deprecated, not deleted) in the host's identity permission
 * registry until the Point of No Return — it
 * is not part of this catalog. See `docs/decisions/permission-catalog-migration.md`
 * for the migration's completion criteria.
 */
export const NAVIGATION_PERMISSIONS = [
  "admin.menus.read",
  "admin.menus.create",
  "admin.menus.update",
  "admin.menus.delete",
  "admin.menus.delete.force",
  "admin.menus.assign",
  "admin.menus.manage",
] as const;

// ---------------------------------------------------------------------------
// Domain events (outbox, async, workspace-scoped)
// ---------------------------------------------------------------------------

/** Stable event names emitted on the outbox for async consumers. */
export const NAVIGATION_EVENTS = [
  "navigation.menu.created",
  "navigation.menu.updated",
  "navigation.menu.deleted",
  "navigation.location.assigned",
  "navigation.location.unassigned",
] as const;

export type NavigationEventName = (typeof NAVIGATION_EVENTS)[number];

export interface NavMenuChangedPayload {
  readonly menuId: UUID;
  readonly slug: string;
}
