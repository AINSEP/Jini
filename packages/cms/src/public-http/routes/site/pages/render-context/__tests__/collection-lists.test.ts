import { describe, expect, it, vi } from "vitest";
import type { ContentTypeRecord } from "@jini-ai/core/contracts/content-types";
import type { EntryRecord } from "../../../../../../entries/index.js";
import * as listing from "../../../../../../listing/index.js";
import { markersOfType, COLLECTION_MARKER_TYPE } from "../../../../../../widgets/markers/index.js";
import { parseCollectionListConfig, humanizeFieldName, entryPublicHref } from "../../../../../../entries/site/public-list.js";
import { formatDateLabel, resolveSiteTimeZoneSafely } from "../../../../../../widgets/date-label.js";
import { resolveCollectionListsForRender, type CollectionListsCollaborators, type CollectionListsRenderDeps } from "../collection-lists.js";

/** @file Collection-marker resolution: the host's injected wrapper attribute reaches the markup, misses keep their fallback. */

const contentType = {
  workspaceId: "w1", key: "books", label: "Books", status: "active", version: 1, tombstonedAt: null,
  fields: [{ name: "author", kind: "text" }],
} as unknown as ContentTypeRecord;
const row = {
  id: "e1", type: "books", slug: "dune", title: "Dune", publishedAt: "2026-01-02T00:00:00.000Z", updatedAt: "2026-01-02T00:00:00.000Z",
  fieldsJson: { ext: { site: { author: "Herbert" } } },
} as unknown as EntryRecord;

/** The real domain functions, bound the way a host binds them from the public subpaths. */
const collaborators: CollectionListsCollaborators = {
  listing: {
    collectionMarkerKey: listing.collectionMarkerKey, splitCollectionMarkerInner: listing.splitCollectionMarkerInner,
    renderEntryList: listing.renderEntryList, listingBatchPath: listing.listingBatchPath,
    listingKeyOfAttributes: listing.listingKeyOfAttributes, readListingBatch: listing.readListingBatch,
    renderListingMore: listing.renderListingMore,
  },
  markers: { markersOfType, COLLECTION_MARKER_TYPE },
  entries: { parseCollectionListConfig, humanizeFieldName, entryPublicHref },
  dates: { formatDateLabel, resolveSiteTimeZoneSafely },
};

function deps(found: ContentTypeRecord | null, warn: CollectionListsRenderDeps["warn"] = () => undefined): Pick<CollectionListsRenderDeps, "workspaceId" | "contentTypeRepo" | "entryRepo" | "entryListAttribute" | "collaborators" | "warn"> {
  return {
    warn,
    collaborators,
    workspaceId: "w1",
    contentTypeRepo: { findByKey: async () => found },
    entryRepo: { listPublishedForDisplay: async () => [row] },
    entryListAttribute: "data-host-entry-list",
  };
}

const marker = `<div data-embed-config='{"type":"collection","id":"books"}'>fallback</div>`;

describe("resolveCollectionListsForRender", () => {
  it("returns an empty map for html without collection markers", async () => {
    expect((await resolveCollectionListsForRender({ deps: deps(contentType), html: "<p>none</p>", pagePath: "/" })).size).toBe(0);
  });

  it("records a miss as undefined when the content type is unknown", async () => {
    const warn = vi.fn();
    const map = await resolveCollectionListsForRender({ deps: deps(null, warn), html: marker, pagePath: "/" });
    expect([...map.values()]).toEqual([undefined]);
    expect(warn.mock.calls).toEqual([[{ code: "content-type-not-registered", collection: "books" }]]);
  });

  it("reports a marker that names no content type, as data and never to the console", async () => {
    const consoleWarn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const warn = vi.fn();
    const none = `<div data-embed-config='{"type":"collection"}'>fallback</div>`;
    const map = await resolveCollectionListsForRender({ deps: deps(contentType, warn), html: none, pagePath: "/" });
    expect([...map.values()]).toEqual([undefined]);
    expect(warn.mock.calls).toEqual([[{ code: "marker-names-no-content-type" }]]);
    expect(consoleWarn).not.toHaveBeenCalled();
    consoleWarn.mockRestore();
  });

  it("reports a rejected config with the parser's reason", async () => {
    const warn = vi.fn();
    const bad = `<div data-embed-config='{"type":"collection","id":"books","sort":"nope"}'>fallback</div>`;
    await resolveCollectionListsForRender({ deps: deps(contentType, warn), html: bad, pagePath: "/" });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toMatchObject({ code: "config-rejected", collection: "books" });
    expect(typeof warn.mock.calls[0]![0].reason).toBe("string");
  });

  it("reports the per-page cap once, with the distinct and resolved counts", async () => {
    const warn = vi.fn();
    const many = Array.from({ length: 12 }, (_, i) => `<div data-embed-config='{"type":"collection","id":"books","limit":${i + 1}}'>f</div>`).join("");
    await resolveCollectionListsForRender({ deps: deps(contentType, warn), html: many, pagePath: "/" });
    expect(warn.mock.calls.filter(([event]) => event.code === "marker-cap-exceeded")).toEqual([[{ code: "marker-cap-exceeded", distinct: 12, resolved: 10 }]]);
  });

  it("renders found entries inside the host's injected wrapper attribute", async () => {
    const map = await resolveCollectionListsForRender({ deps: deps(contentType), html: marker, pagePath: "/" });
    const [html] = [...map.values()];
    expect(html).toContain("data-host-entry-list");
    expect(html).toContain("Dune");
  });
});

it.each([
  { requestedKey: 4, requestedOffset: 1, title: 'Foundation', next: 2 },
  { requestedKey: 7, requestedOffset: 0, title: 'Dune', next: 1 },
])('reads a bounded see-more batch for marker 4 when request key is $requestedKey', async ({ requestedKey, requestedOffset, title, next }) => {
  const books = [row, { ...row, id: 'e2', slug: 'foundation', title: 'Foundation' },
    { ...row, id: 'e3', slug: 'kindred', title: 'Kindred' }];
  const listPublishedForDisplay = vi.fn<CollectionListsRenderDeps['entryRepo']['listPublishedForDisplay']>(
    async ({ query }) => books.slice(query.offset ?? 0, (query.offset ?? 0) + query.limit),
  );
  const pagePath = '/library';
  const config = '{"type":"collection","id":"books","limit":1}';
  const html = `<div data-jini-listing="4" data-embed-config='${config}'>fallback</div>`;
  const map = await resolveCollectionListsForRender({ html, pagePath,
    deps: { ...deps(contentType), entryRepo: { listPublishedForDisplay }, listingBatch: { pagePath, key: requestedKey, after: 1 } },
  });
  expect(listPublishedForDisplay).toHaveBeenCalledExactlyOnceWith({
    workspaceId: 'w1', query: { type: 'books', where: [], sort: { by: 'published', dir: 'desc' }, offset: requestedOffset, limit: 2 },
  });
  const markup = map.get('listing:4:' + config);
  expect(markup).toContain(title);
  expect(markup).not.toContain(title === 'Dune' ? 'Foundation' : 'Kindred');
  expect(markup).toContain(`data-jini-more-href="/library/_more/4/${next}"`);
});

it("forwards authored templates, FAQ data, site dates and missing field values on a final batch", async () => {
  const renderEntryList = vi.fn<CollectionListsCollaborators["listing"]["renderEntryList"]>(() => "<section>Final book</section>");
  const listPublishedForDisplay = vi.fn<CollectionListsRenderDeps["entryRepo"]["listPublishedForDisplay"]>(async () => [{ ...row, publishedAt: null, fieldsJson: {} }]);
  const html = `<div data-jini-listing="4" data-embed-config='{"type":"collection","id":"books","limit":1,"structuredData":"faq-page"}'><template><b>{{title}}</b></template></div>`;
  const result = await resolveCollectionListsForRender({ html, pagePath: "/library", deps: { ...deps(contentType),
    siteTimeZone: { resolveTimeZone: async () => "America/Los_Angeles" },
    entryRepo: { listPublishedForDisplay }, collaborators: { ...collaborators, listing: { ...collaborators.listing, renderEntryList } },
  } });
  expect([...result.values()]).toEqual(["<section>Final book</section>"]);
  expect(renderEntryList.mock.calls).toEqual([[{ items: [{ title: "Dune", href: null, dateIso: "2026-01-02T00:00:00.000Z", dateLabel: "Jan 1, 2026", fields: [{ name: "author", label: "Author", kind: "text", value: undefined }] }], attribute: "data-host-entry-list", options: { template: "<b>{{title}}</b>", columns: 3, layout: "cards", typeKey: "books", structuredData: "faq-page", listingKey: 4 } }]]);
});
