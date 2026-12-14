import { describe, expect, it, vi } from "vitest";
import { createPageRouteRules } from "../page-route-rules.js";
import { THEME_DEFAULT_SENTINEL } from "../page-editor-rules.js";
import type { ThemePageRow } from "../hooks/use-theme-pages.hooks.js";

// Host values are fixtures: the factory must receive route, shell and action policy from its host.
const { pageAdminPath, pagePickerValue, themePageRowMenuItems } = createPageRouteRules({
  deps: {
    THEME_DEFAULT_SENTINEL,
    routeBase: "/pages", rootAlias: "home",
    shellNames: ["pages-default.html", "page-shell.html"],
    actions: { details: { key: "details", label: "Details" }, edit: { key: "edit", label: "Edit" } },
  },
});

const THEME_ROW: ThemePageRow = {
  pageId: "about",
  filePath: "render/pages/about.html",
  published: false,
  resettable: true,
  collidingContent: null,
};

describe("themePageRowMenuItems", () => {
  it("returns exactly Details then Edit — no Disable/Delete, since a theme page has no PostRecord for either", () => {
    const items = themePageRowMenuItems({ row: THEME_ROW, handlers: { onOpenDetails: vi.fn(), onEdit: vi.fn() }, t: (key) => key });
    expect(items.map((i) => i.key)).toEqual(["details", "edit"]);
    expect(items[0]).toMatchObject({ label: "Details" });
    expect(items[1]).toMatchObject({ label: "Edit" });
  });

  it("wires Details' onSelect to onOpenDetails with the row's own pageId, and only onOpenDetails", () => {
    const onOpenDetails = vi.fn();
    const onEdit = vi.fn();
    const items = themePageRowMenuItems({ row: THEME_ROW, handlers: { onOpenDetails, onEdit }, t: (key) => key });
    items.find((i) => i.key === "details")!.onSelect();
    expect(onOpenDetails).toHaveBeenCalledWith("about");
    expect(onEdit).not.toHaveBeenCalled();
  });

  /**
   * PART 4 (2026-08-31): Edit moved out of `ThemePageDetailsModal.tsx`'s own footer into this menu,
   * directly under Details. Takes the row's bare `pageId` — same shape as `onOpenDetails` — rather
   * than building the Theme Studio href itself, since this module stays free of navigation (this
   * file's own header comment, and `rules.ts`'s `ThemePageRowMenuHandlers` doc); the caller
   * (`ThemePagesTab.tsx`) is the one place that turns it into `navigate(themeStudioRoutePath(...))` —
   * the unprefixed route path `navigate()` expects, NOT `themeStudioHref`'s already-`/admin`-prefixed
   * form (2026-09-19 double-prefix bug fix; see `theme-page-publish-state.ts`'s `themeStudioRoutePath`
   * doc for why the two must stay separate).
   */
  it("wires Edit's onSelect to onEdit with the row's own pageId, and only onEdit", () => {
    const onOpenDetails = vi.fn();
    const onEdit = vi.fn();
    const items = themePageRowMenuItems({ row: THEME_ROW, handlers: { onOpenDetails, onEdit }, t: (key) => key });
    items.find((i) => i.key === "edit")!.onSelect();
    expect(onEdit).toHaveBeenCalledWith({ pageId: "about" });
    expect(onOpenDetails).not.toHaveBeenCalled();
  });

  it("translates both labels through the given Translate function", () => {
    const items = themePageRowMenuItems({
      row: THEME_ROW,
      handlers: { onOpenDetails: vi.fn(), onEdit: vi.fn() },
      t: (key) => (key === "Details" ? "Detalles" : key === "Edit" ? "Editar" : key) }
    );
    expect(items.map((i) => i.label)).toEqual(["Detalles", "Editar"]);
  });
});

/**
 * `pageAdminPath` (2026-09-03 consolidation pass) — the one place that now decides slug-vs-id for
 * every page-editor admin link (`Pages.tsx`'s title link and row-menu Edit, `ThemeExplore.tsx`'s and
 * `use-theme-pages.hooks.ts`'s collision links). Regression coverage for the bug family this
 * replaces: `45101306` fixed the root-slug page by switching every link to id, which broke readable
 * URLs for every ordinary page. Pins readable ordinary slugs, the root's `home` alias, and the id
 * fallback that keeps a real `home` page distinct from the root.
 */
describe("pageAdminPath", () => {
  it("prefers the slug for an ordinary page", () => {
    expect(pageAdminPath({ id: "pg1", slug: "about" })).toBe("/pages/about");
  });

  it("uses the home alias for a page holding the literal root slug '/'", () => {
    // Must FAIL if this collapses back to `/pages/${slug}` — `/pages//` cannot match the admin
    // router's `/:slug` pattern (`panels.tsx`) and the link silently does nothing.
    expect(pageAdminPath({ id: "home-1", slug: "/" })).toBe("/pages/home");
  });

  it("falls back to the id for a real page whose slug is 'home'", () => {
    expect(pageAdminPath({ id: "home-2", slug: "home" })).toBe("/pages/home-2");
  });

  it("does not special-case a slug that merely starts with a slash but isn't exactly '/'", () => {
    // Not a real slug shape today (post.ts's isValidSlugFormat rejects it) — mirrors
    // `pagePublicPath`'s identical test above: the equality check is what matters here, not
    // slug-format validation elsewhere.
    expect(pageAdminPath({ id: "pg1", slug: "/about" })).toBe("/pages//about");
  });
});

describe("pageAdminPath refuses handles it cannot navigate to", () => {
  it("refuses a page with no id or slug instead of building an '/undefined' path", () => {
    expect(() => pageAdminPath({ id: "", slug: "" })).toThrow("No page has an id or slug to open. List pages to get their ids.");
  });

  it("names the id when only an id is known, since an id alone is not the page's address", () => {
    expect(() => pageAdminPath({ id: "home", slug: "" })).toThrow("No page has the slug for the id 'home'. List pages to get their ids.");
  });

  it("refuses the root alias without the id it needs to stay distinct from the root page", () => {
    expect(() => pageAdminPath({ id: "", slug: "home" })).toThrow("No page has the id for 'home'.");
  });

  it("still resolves the root page from its alias, which needs no id", () => {
    expect(pageAdminPath({ id: "", slug: "/" })).toBe("/pages/home");
  });
});

it("uses another host's routes, root alias, shell order, fallback and translated action keys", () => {
  const custom = createPageRouteRules({ deps: {
    THEME_DEFAULT_SENTINEL: "host-default", routeBase: "/entries", rootAlias: "start",
    shellNames: ["layout.html", "legacy.html"],
    actions: { details: { key: "inspect", label: "Inspect" }, edit: { key: "open", label: "Open" } },
  } });
  expect(custom.pageAdminPath({ id: "root", slug: "/" })).toBe("/entries/start");
  expect(custom.pageAdminPath({ id: "reserved", slug: "start" })).toBe("/entries/reserved");
  expect(custom.pagePickerValue({ templateChoice: null, availableTemplates: ["legacy.html", "layout.html"] })).toBe("layout.html");
  expect(custom.pagePickerValue({ templateChoice: null, availableTemplates: ["pages-default.html"] })).toBe("host-default");
  const items = custom.themePageRowMenuItems({
    row: THEME_ROW, handlers: { onOpenDetails: vi.fn(), onEdit: vi.fn() }, t: key => `translated:${key}`,
  });
  expect(items.map(({ key, label }) => ({ key, label }))).toEqual([
    { key: "inspect", label: "translated:Inspect" }, { key: "open", label: "translated:Open" },
  ]);
});

describe("pagePickerValue (bare-page ruling 2026-09-23, S6)", () => {
  it("shows the shipped shell filename for a null Page when the theme lists it", () => {
    expect(pagePickerValue({ templateChoice: null, availableTemplates: ["pages-default.html", "blog-post.html"] })).toBe("pages-default.html");
  });

  it("falls back to the legacy page-shell.html name when the theme ships that instead", () => {
    expect(pagePickerValue({ templateChoice: null, availableTemplates: ["page-shell.html", "blog-post.html"] })).toBe("page-shell.html");
  });

  it("prefers pages-default.html over page-shell.html when a theme ships both", () => {
    expect(pagePickerValue({ templateChoice: null, availableTemplates: ["page-shell.html", "pages-default.html"] })).toBe("pages-default.html");
  });

  it("returns the sentinel for a null Page when the theme ships neither shell filename", () => {
    expect(pagePickerValue({ templateChoice: null, availableTemplates: ["blog-post.html"] })).toBe(THEME_DEFAULT_SENTINEL);
  });

  it("passes an explicit bare choice (\"\") straight through, never the sentinel", () => {
    expect(pagePickerValue({ templateChoice: "", availableTemplates: ["pages-default.html"] })).toBe("");
  });

  it("passes a real filename straight through", () => {
    expect(pagePickerValue({ templateChoice: "blog-post.html", availableTemplates: ["pages-default.html", "blog-post.html"] })).toBe("blog-post.html");
  });
});

