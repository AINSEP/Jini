import { useContentRefreshSubscription } from "../../../shell/hooks/use-content-refresh-subscription.hooks.js";
import { loadFailureReason } from "../../../react/components/load-failure-reason.js";
import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import { type Translate } from "@jini-ai/core/text";
import type { AdminMenu, AdminMenuItem, AdminMenuMode } from "../api/menus-api.types.js";
import type { MenusHostKit } from "../menus-host-kit.js";
import { hasPageLinks, type MenuPageChoice } from "../page-link-rules.js";
import type { MenuItemIdSource } from "./menu-tree.js";
import type { MenusPort } from "./menus-port.hooks.js";
import { hydrateMenuForm, type MenuEditorState, type MenuFormState } from "./use-menu-editor-state.hooks.js";
import type { MenuEditorClipboard } from "./use-menu-editor-writes.hooks.js";

/**
 * @file Everything the per-menu tree editor does, so `MenuEditor.tsx` is only markup.
 *
 * Extracted verbatim — same state, same order, same effect, same error strings. `props.menuId ===
 * null` is create mode (unsaved menu, empty tree to start); a non-null id loads and edits an
 * existing menu. Split into sub-hooks behaviour-identically: the state cells and setters live in
 * `use-menu-editor-state.hooks.ts`, Copy HTML embed and Save in `use-menu-editor-writes.hooks.ts`,
 * the immutable tree operations (`mapAtPath` … `moveAtPath`) and the `newItem` factory in
 * `menu-tree.ts`. `countDescendants` and `targetForKind` stay with the editor markup — they're only
 * ever called from inside `ItemRow`'s own markup (confirm copy, select-driven target reshaping), not
 * from this hook's state transitions.
 *
 * Naming follows the `use-<thing>.hooks.ts` convention. Screen-local because nothing outside the
 * menus screen needs it.
 *
 * `deps.port`/`deps.navigate` are injected (see `menus-port.hooks.ts`) rather than reaching for the
 * host's admin client and router directly, sharing the `MenusPort` `use-menus.hooks.ts` also
 * injects. `deps.kit` carries the host's version-conflict test, slug rule, slug-redirect rule and
 * failure channel (`menus-host-kit.ts`).
 *
 * The state/action hooks and the write hooks (`useMenuEditorState`, `useMenuFieldActions`,
 * `useMenuItemActions`, `useMenuCopyEmbed`, `useMenuSave`) are not imported here: they are required
 * fields of `deps.kit`, which the host fills with the implementations in the two sibling files.
 *
 * `deps.t` (standing i18n rule, 2026-08-11 — see `use-menus.hooks.ts`'s identical note): injected
 * so `MenuEditor.tsx` (and `ItemRow`, which it threads `t` into as a prop) source their UI copy
 * from this hook instead of their own locale/dictionary import. This hook's OWN error strings stay
 * hardcoded English (unchanged) — the host reads its admin locale and menus dictionary only inside
 * its wired binding.
 */

interface MenuEditorDependencies {
  port: MenusPort;
  navigate: (path: string, options?: { replace?: boolean }) => void;
  t: Translate;
  /** The host's version-conflict test, slug rules and failure channel — see `menus-host-kit.ts`. */
  kit: MenusHostKit;
  clipboard?: MenuEditorClipboard;
  /** Draft item IDs retain their browser UUID / timestamp fallback with controllable entropy. */
  itemIdSource?: MenuItemIdSource;
  /** The server's nesting limit, when the host changed it (`TreeValidationLimits.maxDepth`);
   *  defaults to `ADMIN_MENU_DEFAULT_MAX_DEPTH`. */
  maxDepth?: number;
}

export interface MenuEditorController {
  /** Re-reads after a failed load; the box's Try again. */
  reload?: (() => unknown) | undefined;
  pageChoices?: MenuPageChoice[] | undefined;
  copyHtmlEmbed: () => Promise<void>;
  copyFeedback: string | null;
  isNew: boolean;
  menu: AdminMenu | null;
  title: string;
  setTitle: (required: { next: string }, optional?: Record<string, never>) => void;
  slug: string;
  setSlug: (required: { next: string }, optional?: Record<string, never>) => void;
  items: AdminMenuItem[];
  /** The active tab: `"items"` ("Options", the tree editor) or `"html"` (raw menu markup). Save
   *  saves this mode; a menu stored in HTML mode opens on the HTML tab. */
  mode: AdminMenuMode;
  /** Switches tabs. The first switch to HTML with no markup yet seeds `menuHtmlStarter` from
   *  the current items (forms' `changeMode` rule); the other mode's data is never cleared. */
  changeMode: (mode: AdminMenuMode) => void;
  html: string;
  setHtml: (html: string) => void;
  message: string | null;
  error: string | null;
  loading: boolean;
  confirmLeave: () => boolean;
  readonly leaveGuardOwner?: "router";
  changeAt: (required: { path: number[]; fn: (item: AdminMenuItem) => AdminMenuItem }, optional?: Record<string, never>) => void;
  removeAt: (required: { path: number[] }, optional?: Record<string, never>) => void;
  addChildAt: (required: { path: number[] }, optional?: Record<string, never>) => void;
  moveTo?: (required: { from: number[]; to: number[]; position: "before" | "inside" | "after" }) => void;
  moveAt: (required: { path: number[]; direction: -1 | 1 }, optional?: Record<string, never>) => void;
  addRootItem: () => void;
  save: () => Promise<void>;
  /**
   * Whether a Save request is currently in flight (S4a, 2026-09-20) — the button had no `disabled`
   * at all, unlike Pages/Posts' twin `saving` field (`PageEditorController.saving`,
   * `PostEditorController.saving` from the same pass, `use-post-editor.hooks.ts` M4). A double click
   * sent two `updateMenuTree` calls carrying the same `expectedVersion`; the first landed, the
   * second's basis was already stale, so the operator saw an error line next to "Saved". Unlike
   * Pages/Posts, this screen has no "later click wins" intent to preserve (Menus has one action, not
   * a Save-vs-Publish race), so `save()` itself drops a same-tick re-entry via a synchronous
   * `useRef` guard rather than letting a second write reach the port at all — see `save()`'s own
   * comment.
   */
  saving: boolean;
  /** The nesting limit the move and add-child controls respect; absent means the server default. */
  maxDepth?: number | undefined;
  /** Bound translator — `MenuEditor.tsx`'s only source of UI copy; see this file's own header. */
  t: Translate;
}

/** The cached per-menu loader; a non-Error rejection becomes the translated load-failure copy. */
function useMenuLoader({ menuId, port, t, useCachedLoader }: { menuId: string | null; port: MenusPort; t: Translate; useCachedLoader: MenusHostKit["useCachedLoader"] }, _optional = {}) {
  const fetchMenu = useCallback(async () => {
    if (menuId === null) throw new Error("menu editor has no menu id to load");
    try { return await port.getMenu({ id: menuId }); }
    catch (error) { throw new Error(loadFailureReason({ error, fallback: t("failed to load menu") })); }
  }, [menuId, port, t]);
  const menuKey = useMemo(() => ["menus", "detail", menuId ?? "new"] as const, [menuId]);
  return useCachedLoader({ key: menuKey, fetch: fetchMenu }, { staleTime: 0 });
}

/** The page catalogue, fetched only while the tree holds a page link. */
function useMenuPageChoices({ port, items, useFetchQuery }: { port: MenusPort; items: AdminMenuItem[]; useFetchQuery: MenusHostKit["useFetchQuery"] }, _optional = {}): MenuPageChoice[] | undefined {
  const needsPages = hasPageLinks({ items });
  const pageQueryFetch = useCallback(async () => {
    if (!port.listPages) throw new Error("menu editor page lookup is unavailable");
    return (await port.listPages({})).pages;
  }, [port]);
  const pageQuery = useFetchQuery({ key: ["menus", "page-options"], fetch: pageQueryFetch }, { enabled: needsPages && !!port.listPages, staleTime: 0 });
  return needsPages ? pageQuery.data : undefined;
}

interface MenuLoadEffectArgs {
  menuId: string | null; isNew: boolean; state: MenuEditorState; loader: ReturnType<typeof useMenuLoader>;
  navigate: MenuEditorDependencies["navigate"]; kit: MenusHostKit;
}

// Stale-response guard (2026-08-12 audit finding): this is a route-param loader — the panel
// router reuses this same component/hook across `/new` and every `/:id`, so navigating from one
// menu to another (or from an existing menu to `/new`) can let an OLDER `getMenu` response land
// after a NEWER one, overwriting the currently-viewed menu with a previous one's data (or, for
// `/new`, populating a blank editor with a stale record — the operator would then be editing and
// saving over the wrong menu). `cancelled` is flipped by this same effect's own cleanup the
// instant `menuId`/`isNew` changes again, before the new run starts — guarded on every completion
// path (`then`/`catch`/`finally`), not just the success path, since an unguarded `finally`
// clearing `loading` is the one most likely to leave stale data on screen with no spinner to flag
// it.
// The loader captures the port; an already hydrated route retains its draft.
function useMenuLoadEffect({ menuId, isNew, state, loader, navigate: currentNavigate, kit }: MenuLoadEffectArgs, { attempt = 0 }: { attempt?: number } = {}): boolean {
  const hydratedRoute = useRef<string | null | undefined>(undefined);
  useEffect(() => () => { hydratedRoute.current = undefined; }, [menuId]);
  const latest = useRef({ navigate: currentNavigate, kit, state });
  latest.current = { navigate: currentNavigate, kit, state };
  const { setCopyFeedback, slugEdited, setLoading, setError } = state;
  useEffect(() => {
    if (hydratedRoute.current === menuId) return undefined;
    const navigate = latest.current.navigate;
    let cancelled = false;
    setCopyFeedback(null);
    slugEdited.current = false;
    if (isNew) {
      hydrateMenuForm({ state: latest.current.state, menu: null });
      setLoading(false);
      hydratedRoute.current = menuId;
      return undefined;
    }
    setLoading(true);
    setError(null);
    // Await a fresh version on every route entry; a retained cache value is only display data.
    loader.load()
      .then(({ menu }) => {
        if (cancelled) return;
        hydratedRoute.current = menuId;
        hydrateMenuForm({ state: latest.current.state, menu });
        // readable-slugs S6b: an old id-based bookmark quietly catches up to the slug URL, same
        // `slugRedirectPath` (`shell/lib/slug-redirect-path.ts`) rule posts/pages/widgets already apply.
        const redirectPath = latest.current.kit.slugRedirectPath({ base: "/menus", requestedId: menuId as string, item: menu });
        if (redirectPath) navigate(redirectPath, { replace: true });
      })
      .catch((e) => {
        if (cancelled) return;
        // Always an `Error`: `fetchMenu` above rethrows every failure as one (with the translated
        // "failed to load menu" fallback for a non-Error rejection), so no second fallback here.
        setError((e as Error).message);
      })
      .finally(() => {
        if (cancelled) return;
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // The setters and `slugEdited` are stable across renders, so listing them keeps the same re-run
    // triggers as before the split: `menuId`, `isNew` and `loader`.
  }, [menuId, isNew, loader, setCopyFeedback, slugEdited, setLoading, setError, attempt]);
  return hydratedRoute.current === menuId;
}

interface MenuRefreshArgs extends MenuEditorDependencies {
  menuId: string | null;
  state: MenuEditorState;
  isDirty: boolean;
  hydrated: boolean;
  saving: boolean;
  saveEpoch: MutableRefObject<number>;
}

function applyMenuRefresh({ editor, menu }: { editor: MenuRefreshArgs; menu: AdminMenu | null }): void {
  const { state, isDirty, navigate, t } = editor;
  // Some hosts return the trashed row. A slug that now resolves to another ID is also no longer this menu.
  const available = menu && menu.status !== "trash" && menu.id === state.menu?.id;
  const changed = t("This menu changed while you were editing. Your edits are still here. Copy them before reloading.");
  const missing = t("This menu is no longer available. Copy your edits before leaving.");
  if (available && menu.version === state.menu?.version) {
    state.setError(previous => previous === changed || previous === missing ? null : previous);
    return;
  }
  state.setMessage(null);
  if (isDirty) {
    state.setError(available ? changed : missing);
    return;
  }
  if (!available) {
    navigate("/menus", { replace: true });
    return;
  }
  state.setError(null);
  state.setCopyFeedback(null);
  hydrateMenuForm({ state, menu });
}

function refreshTarget({ state, hydrated }: MenuRefreshArgs): AdminMenu | null {
  return hydrated && !state.loading ? state.menu : null;
}

function useMenuRefresh(editor: MenuRefreshArgs): void {
  const { menuId, saveEpoch, saving } = editor;
  const route = useMemo(() => ({ queued: false, reading: false, settledSave: saveEpoch.current }), [menuId, saveEpoch]);
  const latest = useRef({ editor, route });
  latest.current = { editor, route };
  const generation = useRef(0);
  useEffect(() => () => { generation.current += 1; }, [route]);
  const savePending = useCallback(() => {
    const { editor, route } = latest.current;
    return editor.saving || route.settledSave !== editor.saveEpoch.current;
  }, []);
  const onRefresh = useCallback(async () => {
    const { editor, route } = latest.current;
    const { menuId, state, port, kit, t } = editor;
    if (menuId === null) return;
    const target = refreshTarget(editor);
    if (!target || savePending()) {
      route.queued = true;
      return;
    }
    route.queued = false;
    route.reading = true;
    const request = ++generation.current;
    const current = () => {
      if (request !== generation.current || route !== latest.current.route) return false;
      route.reading = false;
      if (!savePending()) return true;
      // A read that overlaps a write may see either version. Re-read after publishing the baseline.
      route.queued = true;
      return false;
    };
    try {
      // The URL may contain the old slug. The loaded ID still identifies a renamed menu.
      const { menu } = await port.getMenu({ id: target.id });
      if (!current()) return;
      // Read dirtiness at completion so typing during the fetch cannot be discarded.
      applyMenuRefresh({ editor: latest.current.editor, menu });
    } catch (error) {
      if (!current()) return;
      if (kit.isApiError(error) && error.status === 404) {
        applyMenuRefresh({ editor: latest.current.editor, menu: null });
      } else {
        state.setError(loadFailureReason({ error, fallback: t("failed to load menu") }));
      }
    }
  }, [savePending]);
  useContentRefreshSubscription({ resource: "menus", onRefresh });
  useEffect(() => {
    if (saving) return;
    if (route.settledSave !== saveEpoch.current) {
      route.settledSave = saveEpoch.current;
      if (route.reading) {
        generation.current += 1;
        route.reading = false;
        route.queued = true;
      }
    }
    if (route.queued && editor.hydrated && !editor.state.loading) void onRefresh();
  }, [route, editor.hydrated, editor.state.loading, editor.state.menu, editor.state.error, saving, saveEpoch, onRefresh]);
}

export function useMenuEditor(
  { menuId, dependencies: { port, navigate, t, kit, clipboard, itemIdSource = { crypto: globalThis.crypto, nowMs: Date.now, random: Math.random }, maxDepth } }: { menuId: string | null; dependencies: MenuEditorDependencies },
  _optional = {},
): MenuEditorController {
  const { useMenuEditorState, useMenuFieldActions, useMenuItemActions, useMenuCopyEmbed, useMenuSave, useCachedLoader, useDirtyGuard, useFetchQuery } = kit;
  const isNew = menuId === null;
  const loader = useMenuLoader({ menuId, port, t, useCachedLoader });
  const state = useMenuEditorState({ isNew });
  const { menu, title, slug, items, mode, html, original } = state;
  const pageChoices = useMenuPageChoices({ port, items, useFetchQuery });
  const [attempt, setAttempt] = useState(0);
  const hydrated = useMenuLoadEffect({ menuId, isNew, state, loader, navigate, kit }, { attempt });
  const { confirmLeave, isDirty } = useDirtyGuard<MenuFormState>({ current: { title, slug, items, mode, html }, original }, { host: window, translate: t });
  // Render-time updates let Save and Copy reject stale feedback after a route change.
  const activeMenuIdRef = useRef(menuId);
  activeMenuIdRef.current = menuId;
  const saveEpoch = useRef(0);
  const onSaveStart = useCallback(() => { saveEpoch.current += 1; }, []);
  const { save, saving } = useMenuSave({ state, menuId, isNew, activeMenuIdRef, port, navigate, t, kit, pageChoices }, { onSaveStart });
  useMenuRefresh({ menuId, state, isDirty, hydrated, saving, saveEpoch, port, kit, navigate, t });
  const copyHtmlEmbed = useMenuCopyEmbed({ state, menuId, activeMenuIdRef, clipboard, t, kit });
  const fields = useMenuFieldActions({ state, isNew, kit, pageChoices });
  const tree = useMenuItemActions({ state, itemIdSource }, { maxDepth });
  return {
    reload: () => setAttempt((count) => count + 1),
    pageChoices, copyHtmlEmbed, copyFeedback: state.copyFeedback, isNew, menu, title, setTitle: fields.changeTitle, slug,
    setSlug: fields.changeSlug, items, mode, changeMode: fields.changeMode, html, setHtml: state.setHtml, message: state.message,
    error: state.error, loading: state.loading, confirmLeave, ...tree, save, saving, maxDepth, t,
  };
}
