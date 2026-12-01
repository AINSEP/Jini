import { expect, it, vi } from 'vitest';
import type { PublicPostRecord } from '../../../../../../posts/post.js';
import { parseListingBatchSize } from '../../../../../../listing/batch.js';
import { createListingRequestState, ListingBatchNotFoundError } from '../../../../../../listing/request-state.js';
import { deriveExcerpt } from '../../../../../../seo/seo.js';
import { featuredImageView } from '../../../../../http/site/render/template-render-data.js';
import { resolvePostPreviewsForRender } from '../post-previews.js';

it('fills visible batches before paging, shares the widest plain batch and keeps the first duplicate key', async () => {
  const posts: PublicPostRecord[] = ['hidden', 'one', 'two', 'three'].map(id => ({ id, workspaceId: 'w', title: id, slug: id,
    bodyJson: {}, kind: 'post', bodyFormat: 'html', bodyHtml: '<p>Excerpt</p>', status: 'published', updatedAt: '2026-01-02T00:00:00Z', version: 1 }));
  const order: string[] = [];
  const read = vi.fn(async ({ offset, limit }: { offset: number; limit: number }) => { order.push('read'); return { posts: posts.slice(offset, offset + limit) }; });
  const listed = vi.fn(async (_required: { post: undefined }, optional: { listed?: readonly PublicPostRecord[] } = {}) => {
    expect(optional.listed?.every(post => post.id !== 'hidden')).toBe(true);
    order.push('media'); return new Map();
  });
  const listingBatch = { pagePath: '/blog', key: 7, after: 2, format: 'json' as const };
  const req = {};
  const listingState = createListingRequestState({});
  listingState.recordListingBatchRequest({ req, listingBatch });
  const result = await resolvePostPreviewsForRender({ deps: {
    workspaceId: 'w', listingBatch, listingPage: 1, deriveExcerpt,
    listPublishedPostPreviews: read,
    decidePostMemberAccess: ({ post }) => ({ allowed: post.id !== 'hidden' }),
    postPreviewsBatchSize: marker => parseListingBatchSize({ config: marker.config }, { fallback: 6 }),
    isPagedPostPreviewsMarker: marker => marker.config.paged === true,
    resolveMediaAssetMetadataForRender: listed, resolveMediaTransformVersionsForRender: async () => new Map(),
    siteTimeZoneDep: () => ({}), postPublicPath: ({ slug }) => '/' + slug, featuredImageView,
    resolveAssignedTermsForRender: async () => [{ termId: 't', termName: 'Topic', taxonomyName: 'Tags' }], listingState,
  }, pageHtml: `<div data-embed-config='{"type":"post-previews","limit":1}'></div><div data-embed-config='{"type":"post-previews","limit":2}'></div><div data-jini-listing="7" data-embed-config='{"type":"post-previews","limit":1}'><template data-jini-card>card</template></div><div data-jini-listing="7" data-embed-config='{"type":"post-previews","limit":9}'></div>`, pagePath: '/blog' });
  expect(result?.previews.map(post => post.title)).toEqual(['one', 'two']);
  expect(result?.batches.get(7)?.items.map(post => post.title)).toEqual(['two']);
  expect(result?.batches.get(7)?.nextHref).toBe('/blog/_more/7/3.json');
  expect(read.mock.calls.map(([input]) => input)).toEqual([
    { offset: 0, limit: 3 }, { offset: 3, limit: 3 }, { offset: 2, limit: 2 },
  ]);
  const json = listingState.listingBatchBody({ req, html: '' });
  expect(json?.format).toBe('json');
  expect(JSON.parse(json!.body)).toEqual({ items: [{ title: 'two', href: '/two', date: '2026-01-02T00:00:00Z',
    dateLabel: 'Jan 2, 2026', excerpt: 'Excerpt', cover: null, terms: ['Topic'] }], nextCursor: 3 });
  expect(order.indexOf('media')).toBeGreaterThan(order.lastIndexOf('read'));
});

it('reports a missing numbered page after visibility filtering', async () => {
  const post: PublicPostRecord = { id: 'hidden', workspaceId: 'w', title: 'hidden', slug: 'hidden', bodyJson: {},
    kind: 'post', bodyFormat: 'html', bodyHtml: '', status: 'published', updatedAt: '2026-01-02T00:00:00Z', version: 1 };
  const media = vi.fn(async () => new Map());
  await expect(resolvePostPreviewsForRender({ deps: {
    workspaceId: 'w', listingBatch: undefined, listingPage: 2, deriveExcerpt,
    listPublishedPostPreviews: async () => ({ posts: [post] }), decidePostMemberAccess: () => ({ allowed: false }),
    postPreviewsBatchSize: () => 2, isPagedPostPreviewsMarker: marker => marker.config.paged === true,
    resolveMediaAssetMetadataForRender: media, resolveMediaTransformVersionsForRender: async () => new Map(),
    siteTimeZoneDep: () => ({}), postPublicPath: ({ slug }) => '/' + slug, featuredImageView,
    resolveAssignedTermsForRender: async () => [], listingState: createListingRequestState({}),
  }, pageHtml: `<div data-embed-config='{"type":"post-previews","paged":true}'></div>`, pagePath: '/blog' })).rejects.toBeInstanceOf(ListingBatchNotFoundError);
  expect(media).not.toHaveBeenCalled();
});

it('renders the second visible page with both navigation links and only that page’s cover inputs', async () => {
  const posts: PublicPostRecord[] = ['one', 'private', 'two', 'three'].map(slug => ({
    id: slug, slug, title: slug, workspaceId: 'w', kind: 'post', bodyFormat: 'html', bodyJson: {},
    bodyHtml: '<p>Body</p>', status: 'published', updatedAt: '2026-01-02T00:00:00Z', version: 1,
  }));
  const media = vi.fn(async () => new Map());
  const result = await resolvePostPreviewsForRender({ deps: {
    workspaceId: 'w', listingPage: 2, listingBatch: undefined, deriveExcerpt,
    listPublishedPostPreviews: async ({ offset, limit }) => ({ posts: posts.slice(offset, offset + limit) }),
    decidePostMemberAccess: ({ post }) => ({ allowed: post.id !== 'private' }),
    postPreviewsBatchSize: () => 1, isPagedPostPreviewsMarker: marker => marker.config.paged === true,
    resolveMediaAssetMetadataForRender: media, resolveMediaTransformVersionsForRender: async () => new Map(),
    siteTimeZoneDep: () => ({}), postPublicPath: ({ slug }) => '/' + slug, featuredImageView,
    resolveAssignedTermsForRender: async () => [], listingState: createListingRequestState({}),
  }, pageHtml: `<div data-embed-config='{"type":"post-previews","paged":true}'></div>`, pagePath: '/news' });
  expect(result?.previews).toEqual([]);
  expect(result?.page?.items.map(({ href }) => href)).toEqual(['/two']);
  expect(result?.page?.nav).toBe('<nav class="jini-pagination" aria-label="Pagination"><a class="jini-pagination-prev" rel="prev" href="/news">Newer posts</a> <span class="jini-pagination-status">Page 2 of 3</span> <a class="jini-pagination-next" rel="next" href="/news/page/3">Older posts</a></nav>');
  expect(media).toHaveBeenCalledExactlyOnceWith({ post: undefined }, { listed: [posts[2]] });
});


it('resolves the first numbered page by default and keeps JSON author fields without inventing excerpts', async () => {
  const post: PublicPostRecord = { id: 'one', workspaceId: 'w', title: 'One', slug: 'one', bodyJson: {},
    kind: 'post', bodyFormat: 'html', bodyHtml: '', status: 'published', updatedAt: '2026-01-02T00:00:00Z', version: 1,
    author: 'Ada', showAuthor: true };
  const listingBatch = { pagePath: '/news', key: 7, after: 0, format: 'json' as const };
  const req = {};
  const listingState = createListingRequestState({});
  listingState.recordListingBatchRequest({ req, listingBatch });
  const deps: Parameters<typeof resolvePostPreviewsForRender>[0]['deps'] = {
    workspaceId: 'w', listingPage: undefined, listingBatch, deriveExcerpt: () => undefined,
    listPublishedPostPreviews: async ({ offset, limit }) => ({ posts: [post].slice(offset, offset + limit) }),
    decidePostMemberAccess: () => ({ allowed: true }), postPreviewsBatchSize: () => 1,
    isPagedPostPreviewsMarker: marker => marker.config.paged === true,
    resolveMediaAssetMetadataForRender: async () => new Map(), resolveMediaTransformVersionsForRender: async () => new Map(),
    siteTimeZoneDep: () => ({}), postPublicPath: ({ slug }) => '/' + slug, featuredImageView,
    resolveAssignedTermsForRender: async () => [], listingState,
  };
  expect(await resolvePostPreviewsForRender({ deps, pageHtml: '<p>No listing</p>', pagePath: '/news' })).toBeUndefined();
  const pageHtml = `<div data-embed-config='{"type":"post-previews","paged":true}'></div><div data-jini-listing="7" data-embed-config='{"type":"post-previews"}'></div>`;
  const result = await resolvePostPreviewsForRender({ deps, pageHtml, pagePath: '/news' });
  const item = { title: 'One', href: '/one', dateIso: '2026-01-02T00:00:00Z', dateLabel: 'Jan 2, 2026', featuredImage: null };
  expect(result).toEqual({ previews: [], batches: new Map([[7, { items: [item] }]]), page: { items: [item], nav: '' } });
  const json = listingState.listingBatchBody({ req, html: '' });
  expect(json?.format).toBe('json');
  expect(JSON.parse(json!.body)).toEqual({ items: [{ title: 'One', href: '/one', date: '2026-01-02T00:00:00Z', dateLabel: 'Jan 2, 2026', cover: null, terms: [], author: 'Ada' }], nextCursor: null });
});

it('starts other listing keys at zero and emits HTML batch links when there is no card template', async () => {
  const posts: PublicPostRecord[] = ['one', 'two', 'three'].map(slug => ({
    id: slug, slug, title: slug, workspaceId: 'w', kind: 'post', bodyFormat: 'html', bodyJson: {},
    bodyHtml: '', status: 'published', updatedAt: '2026-01-02T00:00:00Z', version: 1,
  }));
  const read = vi.fn(async ({ offset, limit }: { offset: number; limit: number }) => ({ posts: posts.slice(offset, offset + limit) }));
  const media = vi.fn(async () => new Map());
  const result = await resolvePostPreviewsForRender({ deps: {
    workspaceId: 'w', listingBatch: { pagePath: '/blog', key: 7, after: 1 }, listingPage: undefined, deriveExcerpt,
    listPublishedPostPreviews: read, decidePostMemberAccess: () => ({ allowed: true }),
    postPreviewsBatchSize: () => 1, isPagedPostPreviewsMarker: () => false,
    resolveMediaAssetMetadataForRender: media, resolveMediaTransformVersionsForRender: async () => new Map(),
    siteTimeZoneDep: () => ({}), postPublicPath: ({ slug }) => '/' + slug, featuredImageView,
    resolveAssignedTermsForRender: async () => [], listingState: createListingRequestState({}),
  }, pageHtml: `<div data-jini-listing="7" data-embed-config='{"type":"post-previews"}'></div><div data-jini-listing="8" data-embed-config='{"type":"post-previews"}'></div>`, pagePath: '/blog' });
  expect(result?.previews).toEqual([]);
  expect(result?.batches.get(7)).toEqual({ items: [{ title: 'two', href: '/two', dateIso: '2026-01-02T00:00:00Z', dateLabel: 'Jan 2, 2026', featuredImage: null }], nextHref: '/blog/_more/7/2' });
  expect(result?.batches.get(8)).toEqual({ items: [{ title: 'one', href: '/one', dateIso: '2026-01-02T00:00:00Z', dateLabel: 'Jan 2, 2026', featuredImage: null }], nextHref: '/blog/_more/8/1' });
  expect(read.mock.calls).toEqual([[{ offset: 1, limit: 2 }], [{ offset: 0, limit: 2 }]]);
  expect(media).toHaveBeenCalledExactlyOnceWith({ post: undefined }, { listed: [posts[1], posts[0]] });
});
