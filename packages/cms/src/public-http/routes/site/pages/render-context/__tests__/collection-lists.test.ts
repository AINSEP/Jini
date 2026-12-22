import { describe, expect, it, vi } from "vitest";
import { createRecordingReporter } from "@jini-ai/core/errors/testing";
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

  it("reports a rejected config with fixed copy and a reference", async () => {
    const warn = vi.fn();
    const bad = `<div data-embed-config='{"type":"collection","id":"books","sort":"nope"}'>fallback</div>`;
    const { reporter, reports } = createRecordingReporter({ ids: ["ERR-1111-1111-1111-0001"], iso: "2026-01-01T00:00:00.000Z" });
    await resolveCollectionListsForRender({ deps: { ...deps(contentType, warn), reporter }, html: bad, pagePath: "/" });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toMatchObject({ code: "config-rejected", collection: "books" });
    expect(warn.mock.calls[0]![0].reason).toBe("Check the collection list settings on this page. (error ERR-1111-1111-1111-0001)");
    expect(reports).toHaveLength(1);
  });

  it("names the parser's own reason for the operator when the host injects no reporter", async () => {
    const warn = vi.fn();
    const bad = `<div data-embed-config='{"type":"collection","id":"books","sort":"nope"}'>fallback</div>`;
    const map = await resolveCollectionListsForRender({ deps: deps(contentType, warn), html: bad, pagePath: "/" });
    expect(warn.mock.calls[0]![0].detail).toBe('unknown field in sort: "nope"');
    expect([...map.values()]).toEqual([undefined]);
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
