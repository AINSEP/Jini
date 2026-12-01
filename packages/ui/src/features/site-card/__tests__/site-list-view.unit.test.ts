import { describe, expect, it } from "vitest";
import { DEFAULT_SITE_LIST_PREFS, parseSiteListPrefs, siteListView, SITE_LIST_RECENT_COUNT, toggleListed, type SiteListFilter, type SiteListItem, type SiteListPrefs } from "../site-list-view.js";

const site = (id: string, day: number, name = id): SiteListItem => ({ id, name, createdAt: `2026-01-${String(day).padStart(2, "0")}T00:00:00.000Z` });
const ids = (items: readonly SiteListItem[]) => items.map((item) => item.id);
const view = (items: readonly SiteListItem[], prefs: Partial<SiteListPrefs> = {}, filter: SiteListFilter = "all") =>
  siteListView({ items, prefs: { ...DEFAULT_SITE_LIST_PREFS, ...prefs }, filter });

describe("parseSiteListPrefs", () => {
  it("reads a stored value and drops what does not belong", () => {
    expect(parseSiteListPrefs({ stored: { sort: "name", pinned: ["a", 1], hidden: ["b"], extra: true } })).toEqual({ sort: "name", pinned: ["a"], hidden: ["b"] });
  });

  it.each([[null], [undefined], ["text"], [3]])("falls back to the defaults for %s", (stored) => {
    expect(parseSiteListPrefs({ stored })).toEqual(DEFAULT_SITE_LIST_PREFS);
  });

  it.each(['toString', '__proto__', 'constructor', 0, null, { toString: () => 'name' }])('rejects inherited keys and nonstring sort values: %s', (sort) => {
    expect(parseSiteListPrefs({ stored: { sort } })).toEqual(DEFAULT_SITE_LIST_PREFS);
  });

  it("falls back per field for an unknown sort or a non-list", () => {
    expect(parseSiteListPrefs({ stored: { sort: "size", pinned: "a" } })).toEqual(DEFAULT_SITE_LIST_PREFS);
  });
});

describe("siteListView sorting", () => {
  const items = [site("b", 2), site("a", 3, "Zed"), site("c", 1, "alpha")];

  it("is most recently created first by default", () => {
    expect(ids(view(items).visible)).toEqual(["a", "b", "c"]);
  });

  it("sorts oldest first", () => {
    expect(ids(view(items, { sort: "oldest" }).visible)).toEqual(["c", "b", "a"]);
  });

  it("sorts A-Z without regard to case", () => {
    expect(ids(view(items, { sort: "name" }).visible)).toEqual(["c", "b", "a"]);
    expect(ids(view([site("x", 1, "beta"), site("y", 2, "Alpha")], { sort: "name" }).visible)).toEqual(["y", "x"]);
  });

  it("puts a site with a missing or unreadable date last when newest first, and breaks ties by name", () => {
    const undated = { id: "u", name: "u", createdAt: "" };
    expect(ids(view([undated, site("n", 1)]).visible)).toEqual(["n", "u"]);
    expect(ids(view([site("z", 1), site("m", 1)]).visible)).toEqual(["m", "z"]);
  });

  it("orders two sites with the same name by id, so the list never reshuffles between renders", () => {
    const twinB = { id: "b2", name: "Shop", createdAt: "" };
    const twinA = { id: "a1", name: "shop", createdAt: "" };
    expect(ids(view([twinB, twinA], { sort: "name" }).visible)).toEqual(["a1", "b2"]);
  });

  it("breaks an oldest-first tie on the creation date by name", () => {
    expect(ids(view([site("z", 1), site("m", 1), site("e", 0)], { sort: "oldest" }).visible)).toEqual(["e", "m", "z"]);
  });

  it("keeps pinned sites first whatever the sort", () => {
    expect(ids(view(items, { pinned: ["c"] }).visible)).toEqual(["c", "a", "b"]);
    expect(ids(view(items, { pinned: ["a"], sort: "oldest" }).visible)).toEqual(["a", "c", "b"]);
  });
});

describe("siteListView filters", () => {
  const many = Array.from({ length: SITE_LIST_RECENT_COUNT + 2 }, (_, index) => site(`s${index + 1}`, index + 1));

  it("shows the newest sites by default and leaves the rest to All sites", () => {
    const result = view(many, {}, "pinned-recent");
    expect(result.visible).toHaveLength(SITE_LIST_RECENT_COUNT);
    expect(ids(result.visible)).not.toContain("s1");
    expect(ids(result.visible)).not.toContain("s2");
    expect(result.allCount).toBe(SITE_LIST_RECENT_COUNT + 2);
  });

  it("shows an older pinned site by default as well, first", () => {
    const result = view(many, { pinned: ["s1"] }, "pinned-recent");
    expect(result.visible).toHaveLength(SITE_LIST_RECENT_COUNT + 1);
    expect(result.visible[0]!.id).toBe("s1");
  });

  it("takes Recent by creation date even when the chosen sort is another", () => {
    const result = view(many, { sort: "oldest" }, "pinned-recent");
    expect(ids(result.visible)).not.toContain("s1");
    expect(result.visible[0]!.id).toBe("s3");
  });

  it("does not let a hidden site take a Recent place", () => {
    const newest = `s${many.length}`;
    const result = view(many, { hidden: [newest] }, "pinned-recent");
    expect(ids(result.visible)).not.toContain(newest);
    expect(ids(result.visible)).toContain("s2");
  });

  it("takes a hidden site out of every view but Hidden, even when pinned, and counts it apart", () => {
    const items = [site("a", 1), site("b", 2)];
    const prefs = { hidden: ["a"], pinned: ["a"] };
    expect(ids(view(items, prefs, "pinned-recent").visible)).toEqual(["b"]);
    expect(ids(view(items, prefs, "all").visible)).toEqual(["b"]);
    expect(ids(view(items, prefs, "hidden").visible)).toEqual(["a"]);
    expect(view(items, prefs, "all")).toMatchObject({ allCount: 1, hiddenCount: 1 });
  });

  it("does not count ids of sites that no longer exist", () => {
    expect(view([site("a", 1)], { hidden: ["gone"], pinned: ["gone"] }, "all")).toMatchObject({ allCount: 1, hiddenCount: 0 });
  });

  it("leaves the input order untouched", () => {
    const items = [site("a", 1), site("b", 2)];
    view(items);
    expect(ids(items)).toEqual(["a", "b"]);
  });
});

describe("toggleListed", () => {
  it("adds and removes one id", () => {
    expect(toggleListed({ list: ["a"], id: "b" })).toEqual(["a", "b"]);
    expect(toggleListed({ list: ["a", "b"], id: "a" })).toEqual(["b"]);
  });
});

describe("siteListView running sites (owner 2026-11-06: a running site is never out of sight)", () => {
  const items: SiteListItem[] = [
    ...Array.from({ length: SITE_LIST_RECENT_COUNT }, (_, i) => site(`new${i}`, 20 - i)),
    { ...site("old", 1), running: true },
    { ...site("hid", 2), running: true },
  ];

  it("shows a running site in the default view even when it is not among the newest", () => {
    expect(ids(view(items, {}, "pinned-recent").visible)).toContain("old");
  });

  it("shows a running hidden site in every view but 'Hidden', and counts it as shown", () => {
    const prefs = { hidden: ["hid"] };
    expect(ids(view(items, prefs, "all").visible)).toContain("hid");
    expect(ids(view(items, prefs, "pinned-recent").visible)).toContain("hid");
    expect(ids(view(items, prefs, "hidden").visible)).not.toContain("hid");
    expect(view(items, prefs, "hidden").hiddenCount).toBe(0);
  });
});
