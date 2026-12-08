import type { AdminNavGroup, AdminNavItem } from "@jini-ai/core/contracts/site/nav";
export type { AdminNavGroup, AdminNavItem };
/**
 * @file Pure functions over a panel set: what mounts, what the sidebar shows, what an agent may
 * reach. No DOM, no React, no I/O — every function here is a total function of its arguments,
 * which is what makes the shell's behaviour testable without rendering anything.
 */

import { hasPermission } from '@jini-ai/core/admin-runtime';
import type { AdminPanel } from './types.js';

/** What the host has actually wired, as seen by the registry. */
export interface AdminRegistryContext {
  /** Capability keys with a supplied port. Matched against each panel's `requires`. */
  readonly capabilities?: readonly string[];
  /** The operator's effective permissions, as returned by the host's auth endpoint. May contain
   *  the owner wildcard `"*"` — see `permissions/rules.ts`. */
  readonly permissions?: readonly string[];
}

/**
 * The panels that actually mount, in registration order.
 *
 * A panel is dropped when a capability it requires is not wired, or when the operator lacks one
 * of its permissions. Both are *silent* by design: an unmet requirement means the section does
 * not exist for this build or this operator, which is different from an error.
 *
 * @complexity O(p * (r + m)) — p panels, r requirements each, m permissions each. All three are
 * small, bounded by what a developer typed into a manifest.
 */
export function resolvePanels<T>(
  { panels }: { readonly panels: readonly AdminPanel<T>[] },
  context: AdminRegistryContext = {},
): readonly AdminPanel<T>[] {
  const capabilities = context.capabilities ?? [];
  const permissions = context.permissions ?? [];
  return panels.filter((panel) => {
    const capabilitiesMet = (panel.requires ?? []).every((key) => capabilities.includes(key));
    if (!capabilitiesMet) return false;
    return (panel.permissions ?? []).every((p) => hasPermission({ permissions, permission: p }));
  });
}

/**
 * Derives the sidebar from the resolved panel set.
 *
 * Ordering is deterministic and has to be: groups appear in the order their first member was
 * registered (with the ungrouped row always first), and items sort by `order` ascending with
 * registration order as a stable tiebreak. A nav that reshuffles between builds because two
 * panels share an `order` is a real bug — operators navigate by muscle memory.
 *
 * @complexity O(n log n) on the items within each group; O(n) otherwise.
 */
export function buildNav<T>(
  { panels }: { readonly panels: readonly AdminPanel<T>[] },
  options: { readonly defaultPanelId?: string } = {},
): readonly AdminNavGroup[] {
  // A `Map` iterates in first-insertion order, so it alone records the order each group's first
  // member was registered — no separate order list (and no lookup that could miss) is needed.
  const groups = new Map<string, AdminNavItem[]>();
  // Sentinel for "no group". A panel cannot collide with it: `group` is `string | undefined`, and
  // an explicit empty-string group would be a labelless heading, which is the same thing.
  const UNGROUPED = '';

  const items = panels.flatMap((panel) =>
    panel.nav ? [{ ...panel.nav, id: panel.id, href: panelHref({ panelId: panel.id }, options) }] : []);
  const children = new Map<string, AdminNavItem[]>();
  for (const item of items) {
    if (item.parentId === undefined) continue;
    const siblings = children.get(item.parentId) ?? [];
    siblings.push(item);
    children.set(item.parentId, siblings);
  }
  for (const item of items) {
    if (item.parentId !== undefined) continue;
    const key = item.group ?? UNGROUPED;
    const group = groups.get(key) ?? [];
    groups.set(key, group);
    const nested = children.get(item.id);
    group.push(nested ? { ...item, children: stableSortByOrder(nested) } : item);
  }

  // Ungrouped first regardless of when it was registered — it is the top row, not a peer group.
  const entries = [...groups.entries()];
  const ordered = [
    ...entries.filter(([k]) => k === UNGROUPED),
    ...entries.filter(([k]) => k !== UNGROUPED),
  ];

  return ordered.map(([key, items]) => ({
    ...(key === UNGROUPED ? {} : { label: key }),
    items: stableSortByOrder(items),
  }));
}

/** `Array.prototype.sort` is specified as stable, so equal `order` values keep registration
 *  order — the tiebreak `buildNav` documents. Missing `order` sorts last, not as 0. */
function stableSortByOrder(items: readonly AdminNavItem[]): readonly AdminNavItem[] {
  return [...items].sort((a, b) => (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER));
}

/** Panel id -> its **route path**. `dashboard` is the root, not `/dashboard`, unless the host
 *  assigns root to another default panel. Navigation and agent maps must share that policy. */
export function panelHref(
  { panelId }: { readonly panelId: string },
  { defaultPanelId = 'dashboard' }: { readonly defaultPanelId?: string } = {},
): string {
  return panelId === 'dashboard' && defaultPanelId === 'dashboard' ? '/' : `/${panelId}`;
}

/**
 * The agent-navigable page ids: panel id -> route path.
 *
 * Derived from `agentReachable`, which is left unset on most panels and falls back to
 * `options.defaultReachable` (itself defaulting to `false`) — so with no options this is an
 * allowlist populated only by deliberate opt-in, exactly as the reference implementation's
 * hand-maintained page-map module was. An explicit `agentReachable: false` on a panel always
 * excludes it regardless of `defaultReachable`, so a host that flips the default can still opt a
 * specific panel back out. Detail routes are never gated by either — see `AdminPanel.agentReachable`.
 *
 * `defaultReachable: true` is for a host that has decided navigation-only reachability (getting an
 * agent TO a page) carries no meaningful risk on its own — actually operating a page's controls is
 * a separate, still per-element opt-in (`data-agent-element`) that this default has no effect on.
 * A host for which that isn't true (a panel an agent should never even be told exists) should keep
 * the default false and opt in per panel instead.
 *
 * Note the ordering dependency: callers must pass the **resolved** panel set, not the raw one, or
 * an agent could navigate to a panel whose capability is not wired.
 */
export function buildAgentPageMap<T>(
  { panels }: { readonly panels: readonly AdminPanel<T>[] },
  options: { readonly defaultReachable?: boolean; readonly defaultPanelId?: string } = {},
): Readonly<Record<string, string>> {
  const defaultReachable = options.defaultReachable ?? false;
  const map: Record<string, string> = {};
  panels.forEach((panel) => {
    if ((panel.agentReachable ?? defaultReachable) === true) map[panel.id] = panelHref({ panelId: panel.id }, options);

    // A param-free detail route carrying an `agentPageId` is a destination in its own right —
    // the reference implementation publishes `widget-regions -> /widgets/regions` exactly this
    // way. A route WITH params
    // is skipped: an agent has no id to supply, so publishing it would hand out a path that
    // cannot be navigated. See `AdminRoutePattern.agentPageId`.
    (panel.routes ?? []).forEach((route) => {
      if (!route.agentPageId) return;
      if (route.pattern.includes(':')) return;
      map[route.agentPageId] = `${panelHref({ panelId: panel.id }, options)}${route.pattern}`.replace('//', '/');
    });
  });
  return map;
}

/**
 * The page id a resolved route reports through `data-agent-page`.
 *
 * Deliberately NOT the same question as "which nav row lights up" — that is the panel id, and
 * conflating the two is the documented bug `AdminRoutePattern.agentPageId` exists to prevent.
 *
 * Falls back to the panel id so a detail route reports its list page (`/posts/abc` -> `posts`),
 * which is the nearest id an agent can actually act on.
 */
export function resolveAgentPageId<T>(
  { panels, panelId, view }: { readonly panels: readonly AdminPanel<T>[]; readonly panelId: string | null; readonly view: string | null },
): string | null {
  if (panelId == null) return null;
  const panel = panels.find((p) => p.id === panelId);
  if (!panel) return null;
  const matched = (panel.routes ?? []).find((r) => r.view === view);
  return matched?.agentPageId ?? panel.id;
}

/** Extend the existing page projection with descriptions, templates and entity contracts.
 * Host aliases come from its router adapter, keeping one route owner. Runtime fallback protects
 * older/untyped panels; compile-time contracts and host drift tests require descriptions. @complexity O(p * r) for p panels. */
export function buildAgentScreens<T>(
  { panels }: { panels: readonly AdminPanel<T>[] },
  { defaultReachable = false, paths = {} }: { defaultReachable?: boolean; paths?: Readonly<Record<string, string>> } = {},
) {
  const pages = buildAgentPageMap({ panels }, { defaultReachable });
  return Object.entries(pages).map(([id, originalPath]) => {
    // Every published id came from one of these panels or its route declarations above.
    const panel = panels.find(candidate => candidate.id === id || candidate.routes?.some(route => route.agentPageId === id))!;
    return projectAgentScreen({ id, path: paths[id] ?? originalPath, panel, paths });
  });
}

/** Project the sidebar label or title-case a published route id. */
function screenLabel<T>({ id, panel }: { id: string; panel: AdminPanel<T> }, _options = {}): string {
  const label = panel.id === id ? panel.nav?.label : undefined;
  return label ?? id.split('-').map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(' ');
}

/** Pure projection over the panel's own route declarations; no route may be invented here. */
function projectAgentScreen<T>(
  { id, path, panel, paths }: { id: string; path: string; panel: AdminPanel<T>; paths: Readonly<Record<string, string>> },
  _options = {},
) {
  const label = screenLabel({ id, panel });
  const base = (paths[panel.id] ?? panelHref({ panelId: panel.id })).split('?')[0]!;
  const template = (pattern: string) => `${base === '/' ? '' : base}${pattern}` || '/';
  return {
    id, label, description: panel.description?.trim() || label, path,
    routeTemplates: [...new Set([path.split('?')[0]!, ...(panel.routes ?? []).map(route => template(route.pattern))])],
    allowedQueryParams: panel.allowedQueryParams ?? {},
    entityTargets: entitiesForPage({ id, panel }).map(entity => ({ type: entity.type, routeTemplate: template(entity.pattern) })),
  };
}

/** A secondary destination reports its own page identity, so it must not advertise an editor
 * whose route reports the parent page instead. */
function entitiesForPage<T>({ id, panel }: { id: string; panel: AdminPanel<T> }, _options = {}) {
  return panel.id === id ? panel.agentEntities ?? [] : [];
}
