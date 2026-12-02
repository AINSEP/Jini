import type { DashboardActivityRow, DashboardSiteKeyState } from "./dashboard-view.types.js";

import { type Translate } from '@jini-ai/core/text';
/**
 * @file Pure logic for the `dashboard` feature — everything that computes a value rather than
 * rendering one.
 *
 * Follows the same convention `features/posts/rules.ts` establishes for this app. The one function
 * here (`mergeRecent`) was already a standalone module-level function in `Dashboard.tsx`; it moves
 * here unchanged so it is importable and directly testable without rendering the screen.
 * Now: `features/posts/rules.ts` is the host's; rows are {@link DashboardActivityRow}, the narrow
 * view the port delivers.
 */

/** Merges one list into whatever the other fetch has already delivered and re-sorts, so the panel
 *  is correct whichever request lands first — the two are concurrent and neither can assume it is
 *  the one holding the existing state. Dedupes on id because a row is a post OR a page but the two
 *  endpoints are independent, and a future overlap should not double-render a row.
 *
 * @complexity Time: O(n log n) for the sort, where n = combined row count; space: O(n) for the
 * dedup map and result array.
 * @overallScore 100
 */
export function mergeRecent({ prev, incoming }: { prev: DashboardActivityRow[] | null; incoming: DashboardActivityRow[] }, _options = {}): DashboardActivityRow[] {
  const byId = new Map((prev ?? []).map((row) => [row.id, row]));
  for (const row of incoming) byId.set(row.id, row);
  return [...byId.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/**
 * Where an activity row's title link goes.
 *
 * The panel merges BOTH `listPosts` and `listPages` (see `use-dashboard.hooks.ts`) and labels each
 * row with its own `kind`, but every row used to href `/admin/posts/:id` — so clicking a row
 * plainly labelled "page" opened the post editor with a page id, which `api.getPost` refuses
 * (`api.ts:858`: the detail route is kind-guarded and 404s on a page id).
 *
 * Pages land on the Pages LIST rather than a page editor because `panels.tsx` gives the `pages`
 * panel no detail view — only `posts` has a `post-editor`. Sending a page row to a route that does
 * not exist would trade a wrong-editor 404 for a routing dead end. When the pages-vibecoding
 * workstream lands a page editor, this is the one place that changes.
 *
 * Readable-slugs S6a (2026-09-23): a post row now hrefs its slug, not its id, matching every other
 * post link in the admin (`/posts/:slug`, `use-posts.hooks.ts`'s `createPost`).
 * Now: the detail route and the panel registry are the host's. The Dashboard itself never calls
 * this: it renders `links.activityRow(row)`, which the host binds (usually to this function) so the
 * routes stay the host's to choose.
 */
export function activityRowHref(row: Pick<DashboardActivityRow, "id" | "kind" | "slug">): string {
  return row.kind === "page" ? "/admin/pages" : `/admin/posts/${row.slug}`;
}

/** The active theme's name on `lib/content-refresh-bus.ts` (see `taxonomy/rules.ts`'s
 *  `TAXONOMY_RESOURCE`). A finished assistant run announces every resource, theme activations included.
 * Now: the bus is the shell's `shell/lib/content-refresh-bus.ts`.
 */
export const ACTIVE_THEME_RESOURCE = "themes";

/** The Appearance card's theme label — the active theme's `theme.json` display name, or its id when
 *  the presentation read carries no name for it. */
export function activeThemeName(presentation: {
  settings: { activeThemeId: string };
  availableThemes?: ReadonlyArray<{ id: string; name?: string }>;
}): string {
  const id = presentation.settings.activeThemeId;
  return presentation.availableThemes?.find((theme) => theme.id === id)?.name || id;
}

/** The Posts stat card's meta line — blank while `published` is still pending (`null`). */
export function postsStatMeta({ published, t }: { published: number | null; t: Translate }, _options = {}): string {
  return published === null ? "" : t("{count} published").replace("{count}", () => String(published));
}

/** The Pages stat card's meta line — blank while `drafts` is still pending, singular/plural
 *  otherwise. */
export function pagesStatMeta({ drafts, t }: { drafts: number | null; t: Translate }, _options = {}): string {
  if (drafts === null) return "";
  return t(drafts === 1 ? "{count} draft" : "{count} drafts").replace("{count}", () => String(drafts));
}

/** The Comments stat card's meta line. Note this reads `StatState.value` directly rather than a
 *  loading-aware wrapper: `null !== 0`, so it reads "awaiting moderation" while the count is still
 *  pending, same as before this was extracted — preserved rather than fixed, since a moderation
 *  queue of unknown size defaulting to "may need attention" is arguably the safer default anyway. */
export function commentsStatMeta({ pendingCount, t }: { pendingCount: number | null; t: Translate }, _options = {}): string {
  return t(pendingCount === 0 ? "nothing to review" : "awaiting moderation");
}

/**
 * Password-banner plan (2026-09-24), Slice 3. Whether the dashboard should show the default-
 * password nag banner: the server says the caller is still on the default AND the operator hasn't
 * dismissed it in this browser. `usesDefault === null` (status still loading, or the fetch failed
 * and was swallowed — see `use-dashboard.hooks.ts`) reads as "don't show", the same fail-closed
 * default an advisory nag should have: a transient fetch error must never be read as "you're on the
 * default password" and a transient one must never be read as "you're safe" either, so the only
 * state that shows the banner is an explicit, confirmed `true`.
 *
 * @complexity O(1).
 */
export function shouldShowDefaultPasswordBanner({ usesDefault, dismissed }: { usesDefault: boolean | null; dismissed: boolean }, _options = {}): boolean {
  return usesDefault === true && !dismissed;
}

const SITE_KEY_WARNINGS: ReadonlyMap<DashboardSiteKeyState, string> = new Map<DashboardSiteKeyState, string>([
  ["missing-with-data", "This site has saved credentials, but no site key was found to open them."],
  ["mismatch", "This site's key doesn't match the one its data was saved with. Saved credentials can't be opened."],
  ["invalid", "This site's key isn't in a usable format. Saved credentials can't be opened."],
]);

/** Only confirmed credential-access problems interrupt the dashboard. Fresh sites, active keys
 * and unknown/failed reads stay quiet. Presence is separate from translated text: an empty
 * translation must never hide a confirmed warning. @complexity O(1). */
export function siteKeyBanner({ state, t }: { state: DashboardSiteKeyState | undefined; t: Translate }, _options = {}): { showSiteKeyBanner: boolean; siteKeyBannerMessage: string } {
  const key = state === undefined ? null : SITE_KEY_WARNINGS.get(state) ?? null;
  return { showSiteKeyBanner: key !== null, siteKeyBannerMessage: key === null ? "" : t(key) };
}

/**
 * Site-key plan (2026-09-24) §A.6. Whether the dashboard should show the site-key warning banner.
 * Only 3 of the 5 {@link AdminSiteKeyState} values are urgent enough to interrupt the landing
 * screen: `"missing-with-data"` (saved credentials exist but nothing can open them),
 * `"mismatch"` (the active key doesn't match what the data was sealed under), and `"invalid"` (a
 * source was found but fails hex validation). Plain `"missing"` is the ordinary state of a brand
 * new site before its first key is minted at boot (`ensureSiteKey`) — not an error, so no banner.
 * `"active"` is the normal case. `undefined` (status still loading, or the fetch failed and was
 * swallowed — see `use-dashboard.hooks.ts`) also renders nothing, the same fail-closed default
 * {@link shouldShowDefaultPasswordBanner} uses for its own advisory nag: a transient fetch error
 * must never be read as "something is wrong with your site key" any more than as "it's fine".
 *
 * @complexity O(1).
 * Now: the state type here is {@link DashboardSiteKeyState}.
 */
export function shouldShowSiteKeyBanner({ state }: { state: DashboardSiteKeyState | undefined }, _options = {}): boolean {
  return state !== undefined && SITE_KEY_WARNINGS.has(state);
}

/** The warning's translated copy; unknown states deliberately have no message. */
export function siteKeyBannerCopy(required: { state: DashboardSiteKeyState | undefined; t: Translate }, _options = {}): string {
  return siteKeyBanner(required).siteKeyBannerMessage;
}
