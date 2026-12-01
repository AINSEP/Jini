import { expect, test } from 'vitest';
import { exportSite, extractAssetUrls, rewriteRouteBodyForBasePath } from '../entry.js';
import type { ExportFetchPort, ExportSiteArgs } from '../entry.js';
import { scriptAssetLocations } from '../dynamic-asset-locations.js';

interface Asset { url: string; type: string; body: string }

test('script scanning stops at the shared reference budget without consuming a later token', () => {
  const budget = { characters: 100, references: 1 };
  const script = "'/first.png'; '/second.png'";
  expect(scriptAssetLocations({ script, start: 20, budget })).toEqual([
    { start: 21, end: 31, kind: 'url' },
  ]);
  expect(budget).toEqual({ characters: 73, references: 0 });
});
const PREFIX = '/theme-assets/runtime/';
const json = ({ name, links }: { name: string; links: string[] }, _optional = {}): Asset => ({
  url: PREFIX + name + '.json', type: 'application/json', body: JSON.stringify({ items: links.map(src => ({ src })) }),
});

/** Use the public entry, real responses and a memory writer; no code under test is mocked. */
function fixture({ html, assets }: { html: string; assets: readonly Asset[] }, _optional = {}) {
  const writes = new Map<string, string | Buffer>();
  const requests: { url: string; init: RequestInit | undefined }[] = [];
  let closes = 0;
  const fetch: ExportFetchPort = async ({ url }, optional = {}) => {
    requests.push({ url, init: optional.init });
    const path = new URL(url).pathname;
    if (path === '/') return new Response(html, { headers: { 'content-type': 'text/html' } });
    const asset = assets.find(item => item.url === path);
    return asset ? new Response(asset.body, { headers: { 'content-type': asset.type } }) : new Response(null, { status: 404 });
  };
  const args: ExportSiteArgs = {
    outputDir: '/capture', fetch, assetUrlPrefixes: ['/theme-assets/'], requestHeaders: { 'x-export': '1' },
    manifest: { build: async () => ({ routes: [{ path: '/', kind: 'home', label: 'home' }], skipped: [] }) },
    app: { open: async () => ({ baseUrl: 'http://127.0.0.1:4000', close: async () => { closes++; } }) },
    writer: { prepare: async () => {}, write: async ({ outputFile, data }) => { writes.set(outputFile, data); } },
    assetSource: { listThemeFiles: async () => [] },
    themeLayout: { resolve: () => ({ pagesDir: 'pages', assetUrlPrefix: PREFIX }) },
    security: { transformHtml: ({ html: body }) => body },
    errorPage: { outputFile: '404.html', acceptStatus: ({ status }) => status === 404 },
    describeError: ({ error }) => error instanceof Error ? error.message : 'Export failed.',
  };
  return { args, writes, requests, closes: () => closes };
}

test('TB22: exports a public video referenced only by an inline script', async () => {
  const video: Asset = { url: PREFIX + 'hero.mp4', type: 'video/mp4', body: 'hero-video-bytes' };
  const html = `<video id="hero"></video><script>document.querySelector('#hero').src = '${video.url}';</script>`;
  const f = fixture({ html, assets: [video] });
  const report = await exportSite(f.args);
  expect(report.assets.failed).toEqual([]);
  expect(report.assets.succeeded).toEqual([{ url: video.url, outputFile: video.url.slice(1), data: Buffer.from(video.body), contentType: video.type }]);
  expect(f.writes.get(video.url.slice(1))).toEqual(Buffer.from(video.body));
  expect(f.writes.get('index.html')).toBe(html);
  expect(f.closes()).toBe(1);
});

test('TB22: exports a data-referenced wall manifest and its public image', async () => {
  const image: Asset = { url: PREFIX + 'wall/one.svg', type: 'image/svg+xml', body: '<svg/>' };
  const manifest = json({ name: 'wall', links: [image.url] });
  const f = fixture({ html: `<div data-wall-manifest="${manifest.url}"></div>`, assets: [manifest, image] });
  const report = await exportSite(f.args, { basePath: '/preview' });
  expect(report.assets.failed).toEqual([]);
  expect(report.assets.succeeded.map(asset => asset.url)).toEqual([manifest.url, image.url]);
  expect(f.writes.get('index.html')).toBe(`<div data-wall-manifest="/preview${manifest.url}"></div>`);
  expect(String(f.writes.get(manifest.url.slice(1)))).toBe(JSON.stringify({ items: [{ src: '/preview' + image.url }] }));
  expect(f.writes.get(image.url.slice(1))).toEqual(Buffer.from(image.body));
  expect(f.requests.map(item => new URL(item.url).pathname)).toEqual(['/', manifest.url, image.url]);
});

test('TB22: exports an image reached through two linked JSON manifests', async () => {
  const image: Asset = { url: PREFIX + 'wall/two.svg', type: 'image/svg+xml', body: '<svg><title>Two</title></svg>' };
  const inner = json({ name: 'inner', links: [image.url] });
  const outer: Asset = { url: PREFIX + 'outer.json', type: 'application/json', body: JSON.stringify({ href: inner.url }) };
  const f = fixture({ html: `<link rel="manifest" href="${outer.url}">`, assets: [outer, inner, image] });
  const report = await exportSite(f.args);
  expect(report.routes.failed).toEqual([]);
  expect(report.assets.failed).toEqual([]);
  expect(report.assets.succeeded.map(asset => asset.url)).toEqual([outer.url, inner.url, image.url]);
  for (const asset of [outer, inner, image]) expect(f.writes.get(asset.url.slice(1))).toEqual(Buffer.from(asset.body));
  for (const request of f.requests) {
    expect(new URL(request.url).origin).toBe('http://127.0.0.1:4000');
    expect(request.init?.redirect).toBe('manual');
    expect(new Headers(request.init?.headers).get('x-export')).toBe('1');
    expect(request.init?.signal).toBeInstanceOf(AbortSignal);
  }
});

test('deduplicates manifest cycles, diamonds, fragments and physical output variants', async () => {
  const image: Asset = { url: PREFIX + 'same.svg', type: 'image/svg+xml', body: '<svg/>' };
  const outer = json({ name: 'outer', links: [PREFIX + 'inner.json', image.url, image.url + '?v=2'] });
  const inner = json({ name: 'inner', links: [outer.url, image.url + '#icon', image.url] });
  const f = fixture({ html: `<div data-wall="${outer.url}"></div>`, assets: [outer, inner, image] });
  const report = await exportSite(f.args);
  expect(report.assets.failed).toEqual([]);
  expect(f.requests.map(item => new URL(item.url).pathname)).toEqual(['/', outer.url, inner.url, image.url]);
  expect(report.assets.succeeded.map(asset => asset.url)).toEqual([outer.url, inner.url, image.url]);
});

test('dynamic discovery ignores comments, prose, markup strings, templates and foreign or non-allowed URLs', () => {
  const html = `<p>${PREFIX}prose.png</p><!-- <div data-wall="${PREFIX}comment.json"></div> -->
    <div data-wall="https://elsewhere.test${PREFIX}foreign.json" data-protocol="//elsewhere.test/x"
      data-private="/private/config.json" data-example='{"src":"${PREFIX}example.png"}'></div>
    <script>// '${PREFIX}line.png'
    /* "${PREFIX}block.png" */
    const markup = '<img src="${PREFIX}markup.png">';
    const template = \`${PREFIX}\${name}.png\`;
    const remote = 'https://elsewhere.test${PREFIX}remote.png';
    const actual = '${PREFIX}hero.mp4';</script>
    <script type="text/plain">'${PREFIX}plain.png'</script>
    <script src="/private/external.js">'${PREFIX}fallback.png'</script>`;
  expect(extractAssetUrls({ html, prefixes: ['/theme-assets/'] })).toEqual([PREFIX + 'hero.mp4']);
});

test('script discovery never evaluates authored JavaScript or rewrites it under a base path', async () => {
  const video: Asset = { url: PREFIX + 'literal.mp4', type: 'video/mp4', body: 'video' };
  const html = `<script>throw new Error('must not execute'); globalThis.__exportProbe = '${video.url}';</script>`;
  const f = fixture({ html, assets: [video] });
  const report = await exportSite(f.args, { basePath: '/preview' });
  expect(report.assets.failed).toEqual([]);
  expect(f.writes.get(video.url.slice(1))).toEqual(Buffer.from('video'));
  expect(f.writes.get('index.html')).toBe(html);
  expect(report.basePathRewriteWarning).toContain('JavaScript');
});

test('discovery bounds dynamic reference count, URL length and inline source bytes', () => {
  const attributes = Array.from({ length: 257 }, (_, index) => `<div data-wall="${PREFIX}${index}.json"></div>`).join('');
  const found = extractAssetUrls({ html: attributes, prefixes: ['/theme-assets/'] });
  expect(found).toHaveLength(256);
  expect(found).not.toContain(PREFIX + '256.json');
  expect(extractAssetUrls({ html: `<div data-wall="${PREFIX}${'a'.repeat(2048)}"></div>`, prefixes: ['/theme-assets/'] })).toEqual([]);
  const script = `<script>${' '.repeat(262144)}'${PREFIX}late.mp4';</script>`;
  expect(extractAssetUrls({ html: script, prefixes: ['/theme-assets/'] })).toEqual([]);
});

test('discovered traversal paths are refused before transport and redirects are never followed', async () => {
  const f = fixture({ html: `<div data-wall="${PREFIX}%2e%2e/private.json"></div><script>'${PREFIX}redirect.mp4'</script>`, assets: [] });
  const fetch = f.args.fetch;
  f.args.fetch = async (input, optional) => {
    if (!input.url.endsWith('redirect.mp4')) return fetch(input, optional);
    f.requests.push({ url: input.url, init: optional?.init });
    return new Response(null, { status: 302, headers: { location: 'https://elsewhere.test/secret' } });
  };
  const report = await exportSite(f.args);
  expect(report.assets.failed.map(item => item.url)).toEqual([PREFIX + '%2e%2e/private.json', PREFIX + 'redirect.mp4']);
  expect(f.requests.map(item => new URL(item.url).pathname)).toEqual(['/', PREFIX + 'redirect.mp4']);
  expect(f.requests[1]!.init?.redirect).toBe('manual');
  expect(f.writes.size).toBe(1);
});

test('caps recursive depth and reports the missing dependency rather than silently succeeding', async () => {
  const assets = Array.from({ length: 10 }, (_, index) => json({ name: String(index), links: [PREFIX + (index + 1) + '.json'] }));
  const f = fixture({ html: `<link href="${assets[0]!.url}">`, assets });
  const report = await exportSite(f.args);
  expect(report.assets.succeeded.map(asset => asset.url)).toEqual(assets.slice(0, 9).map(asset => asset.url));
  expect(report.assets.failed).toEqual([{ url: assets[9]!.url, reason: 'Asset discovery stopped after 8 dependency levels.' }]);
  expect(f.requests).toHaveLength(10);
});

test('caps the asset queue even when a JSON manifest has more than 2000 unique children', async () => {
  const children = Array.from({ length: 2001 }, (_, index) => PREFIX + index + '.svg');
  const manifest = json({ name: 'many', links: children });
  const f = fixture({ html: `<link href="${manifest.url}">`, assets: [manifest] });
  f.args.fetch = async ({ url }) => {
    f.requests.push({ url, init: undefined });
    const pathname = new URL(url).pathname;
    const body = pathname === '/' ? `<link href="${manifest.url}">` : pathname === manifest.url ? manifest.body : '<svg/>';
    return new Response(body, { headers: { 'content-type': pathname === '/' ? 'text/html' : pathname === manifest.url ? 'application/json' : 'image/svg+xml' } });
  };
  const report = await exportSite(f.args);
  expect(report.assets.succeeded).toHaveLength(2000);
  expect(report.assets.failed).toEqual([{ url: children[1999], reason: 'Asset discovery stopped after 2000 assets.' }]);
  expect(f.requests).toHaveLength(2001);
});

test('refuses an oversized streamed JSON body, cancels it and closes the app', async () => {
  const manifest = json({ name: 'large', links: [] });
  const f = fixture({ html: `<link href="${manifest.url}">`, assets: [] });
  let cancelled = false;
  const fetch = f.args.fetch;
  f.args.fetch = async (input, optional) => input.url.endsWith('large.json') ? new Response(new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(new Uint8Array(1024 * 1024)); controller.enqueue(new Uint8Array(1)); },
    cancel() { cancelled = true; },
  }), { headers: { 'content-type': 'application/json', 'content-length': '0' } }) : fetch(input, optional);
  const report = await exportSite(f.args);
  expect(report.assets.succeeded).toEqual([]);
  expect(report.assets.failed).toHaveLength(1);
  expect(report.assets.failed[0]!.reason).toContain('JSON asset exceeds the 1048576 byte limit.');
  expect(cancelled).toBe(true);
  expect(f.writes.has(manifest.url.slice(1))).toBe(false);
  expect(f.closes()).toBe(1);
});

test('caps cumulative JSON bytes across otherwise valid manifests', async () => {
  const assets = Array.from({ length: 9 }, (_, index): Asset => ({
    url: PREFIX + index + '.json', type: 'application/json', body: ' '.repeat(1024 * 1024 - 2) + '{}',
  }));
  const f = fixture({ html: assets.map(asset => `<link href="${asset.url}">`).join(''), assets });
  let reads = 0, cancelled = false;
  const fetch = f.args.fetch;
  f.args.fetch = async (input, optional) => input.url.endsWith('8.json') ? new Response(new ReadableStream<Uint8Array>({
    pull(controller) { reads++; controller.enqueue(new Uint8Array(1)); },
    cancel() { cancelled = true; },
  }, { highWaterMark: 0 }), { headers: { 'content-type': 'application/json' } }) : fetch(input, optional);
  const report = await exportSite(f.args);
  expect(report.assets.succeeded.map(asset => asset.url)).toEqual(assets.slice(0, 8).map(asset => asset.url));
  expect(report.assets.failed).toHaveLength(1);
  expect(report.assets.failed[0]!.reason).toContain('JSON asset discovery exceeds the 8388608 byte total limit.');
  expect(f.writes.has(assets[8]!.url.slice(1))).toBe(false);
  expect(reads).toBe(0);
  expect(cancelled).toBe(true);
});

test('keeps rewriting existing URL attributes while discovering arbitrary URL-valued data attributes', () => {
  const body = `<div data-wall-manifest="${PREFIX}wall.json" data-label="unrelated text"></div><img src="${PREFIX}image.svg">`;
  expect(rewriteRouteBodyForBasePath({ path: '/', body, basePath: '/repo' })).toBe(
    `<div data-wall-manifest="/repo${PREFIX}wall.json" data-label="unrelated text"></div><img src="/repo${PREFIX}image.svg">`,
  );
});

test('recursive JSON discovery keeps link-field and same-site prefix policies', async () => {
  const image: Asset = { url: PREFIX + 'image.svg', type: 'image/svg+xml', body: '<svg/>' };
  const inner: Asset = { url: PREFIX + 'inner.json', type: 'application/json', body: JSON.stringify({
    src: image.url, private: { src: '/private/config.json' }, remote: { href: 'https://other.test' + image.url },
    protocol: { url: '//other.test' + image.url }, description: PREFIX + 'prose.svg',
  }) };
  const outer = json({ name: 'outer', links: [inner.url] });
  const f = fixture({ html: `<link href="${outer.url}">`, assets: [outer, inner, image] });
  const report = await exportSite(f.args);
  expect(report.assets.failed).toEqual([]);
  expect(f.requests.map(item => new URL(item.url).pathname)).toEqual(['/', outer.url, inner.url, image.url]);
  expect(f.writes.get(image.url.slice(1))).toEqual(Buffer.from('<svg/>'));
});

test('reports a missing recursive dependency and leaves malformed manifests untouched', async () => {
  const malformed: Asset = { url: PREFIX + 'broken.json', type: 'application/json', body: '{"src":"' + PREFIX + 'phantom.svg"' };
  const inner = json({ name: 'inner', links: [PREFIX + 'missing.svg', malformed.url] });
  const outer = json({ name: 'outer', links: [inner.url] });
  const f = fixture({ html: `<link href="${outer.url}">`, assets: [outer, inner, malformed] });
  const report = await exportSite(f.args);
  expect(report.assets.failed).toEqual([{ url: PREFIX + 'missing.svg', reason: `GET ${PREFIX}missing.svg -> 404` }]);
  expect(f.writes.get(malformed.url.slice(1))).toEqual(Buffer.from(malformed.body));
  expect(f.requests.map(item => new URL(item.url).pathname)).toEqual(['/', outer.url, inner.url, PREFIX + 'missing.svg', malformed.url]);
});
