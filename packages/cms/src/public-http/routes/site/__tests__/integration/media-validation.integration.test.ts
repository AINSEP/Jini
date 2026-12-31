import { createHash } from "node:crypto";
import { InMemoryBlobStore } from "../../../../../media/blob-store.memory.js";
import { InMemoryAssetBlobRepo, InMemoryAssetRenditionRepo, InMemoryMediaRepo, InMemoryTransformDefinitionRepo } from "../../../../../media/repo.memory.js";
import { InMemoryImageTransformer } from "../../../../../media/image-transformer.js";
import { ImageSourceCorruptError, ImageTransformUnavailableError } from "../../../../../media/image-transformer.sharp.js";
import { sanitizeOriginalBytes } from "../../../../../media/original-response.js";
import type { MediaRecord } from "../../../../../media/types.js";
import { createRecordingReporter } from '@jini-ai/core/errors/testing';
import { expect, it, vi } from 'vitest';
import { createPublicMediaHandlers, mediaOriginalVideoRoute, mediaRenditionRoute } from '../../media-rendition.js';

it('makes denied and missing replies identical and reads neither validators nor bytes after denial', async () => {
  for (const original of [false, true]) {
    const replies: unknown[] = [];
    for (const allowed of [false, true]) {
      let status = 200;
      const headers: Record<string, string> = {};
      let body: unknown;
      const res: Parameters<typeof mediaRenditionRoute>[0]['res'] = {
        status: code => { status = code; return res; }, set: (name, value) => { headers[name] = value; return res; },
        json: value => { body = value; }, end: () => {}, send: () => {},
      };
      const hash = vi.fn(() => 'tag');
      const transformRead = vi.fn(async () => null);
      const bytes = vi.fn(async () => new Uint8Array());
      const deps = {
        workspaceId: 'w', access: { decide: async () => ({ allowed, gated: false, record: allowed ? null : { id: 'asset', status: 'active', source: { sha256: 'source' } } }) },
        readEntitlement: async () => () => false, hash,
        rendition: { transformRepo: { findByNameVersion: transformRead } },
        original: { mediaRepo: { findById: async () => null, findBySlug: async () => null } },
        blobStore: { get: bytes },
      } as unknown as Parameters<typeof mediaRenditionRoute>[0]['deps'];
      const facts = { assetId: 'asset', transformSpec: 'public.v1', ifNoneMatch: () => '"tag"', range: () => undefined };
      if (original) await mediaOriginalVideoRoute({ deps, facts, res });
      else {
        deps.resolveMediaRendition = async () => ({ outcome: 'not-found' });
        await mediaRenditionRoute({ deps, facts, res });
      }
      replies.push({ status, headers, body });
      expect(status).toBe(404);
      expect(hash).not.toHaveBeenCalled();
      expect(transformRead).not.toHaveBeenCalled();
      expect(bytes).not.toHaveBeenCalled();
    }
    expect(replies[0]).toEqual(replies[1]);
  }
});

it('uses the same normalized original handler for both URL variants without eager entitlement or cache capture', async () => {
  let cacheReads = 0;
  const resolveContext = vi.fn();
  const access = { decide: vi.fn(async () => ({ allowed: false, gated: true, record: null })) };
  const createRenditionAccess = vi.fn(() => access);
  const accessDeps = { get cache() { cacheReads++; return new Map(); } } as unknown as Parameters<typeof createPublicMediaHandlers>[0]['accessDeps'];
  const handlers = createPublicMediaHandlers({ deps: {} as Parameters<typeof createPublicMediaHandlers>[0]['deps'], accessDeps, createRenditionAccess,
    createMemberAccessResolver: () => ({ resolveContext, decide: () => ({ allowed: false }) }), readSessionToken: vi.fn(), nowIso: vi.fn(), resolvePostMemberAccess: vi.fn(),
    writer: { status: ({ response, code }: { response: Parameters<typeof mediaRenditionRoute>[0]['res']; code: number }) => { response.status(code); }, set: ({ response, name, value }) => { response.set(name, value); },
      json: ({ response, body }) => { response.json(body); }, end: ({ response }) => { response.end(); }, send: ({ response, bytes }) => { response.send(bytes); } },
    sendMediaOriginalTrashed: vi.fn(), writeMediaOriginalReply: vi.fn() });
  expect(cacheReads).toBe(0); expect(createRenditionAccess).not.toHaveBeenCalled();
  expect(handlers.original.path).toEqual(['/m/:assetId/original', '/m/:assetId/original.:ext']);
  const replies: unknown[] = [];
  for (const params of [{ assetId: 'asset' }, { assetId: 'asset', ext: 'svg' }]) {
    const res: Parameters<typeof mediaRenditionRoute>[0]['res'] = { status: code => { replies.push(code); return res; }, set: (name, value) => { replies.push([name, value]); return res; }, json: body => { replies.push(body); }, end: vi.fn(), send: vi.fn() };
    await handlers.original.handle({ request: {}, params, ifNoneMatch: () => undefined, range: () => undefined, response: res });
  }
  expect(replies.slice(0, 3)).toEqual(replies.slice(3));
  expect(resolveContext).not.toHaveBeenCalled();
});

type Route = Parameters<typeof mediaRenditionRoute>[0];

function responseFixture() {
  const result: { status: number; headers: Record<string, string>; body: unknown; ended: boolean } = {
    status: 200, headers: {}, body: undefined, ended: false,
  };
  const res: Route['res'] = {
    status: code => { result.status = code; return res; },
    set: (name, value) => { result.headers[name] = value; return res; },
    json: body => { result.body = body; },
    send: bytes => { result.body = bytes; },
    end: () => { result.ended = true; },
  };
  return { result, res };
}

function mediaFixture() {
  const workspaceId = 'coast';
  const createdAt = '2026-01-02T00:00:00Z';
  const record: MediaRecord = {
    id: 'asset-7', slug: 'coast-captions', workspaceId, title: 'Coast', alt: '', caption: '', credit: '',
    source: { sha256: 'source-sha', contentType: 'image/jpeg' }, status: 'active', createdAt, updatedAt: createdAt,
    version: 1, width: null, height: null, cssClass: null, htmlAttributes: null,
  };
  const mediaRepo = new InMemoryMediaRepo({}, { initialRows: [record] });
  const assetBlobRepo = new InMemoryAssetBlobRepo({});
  const renditionRepo = new InMemoryAssetRenditionRepo({});
  const transformRepo = new InMemoryTransformDefinitionRepo({}, { initialRows: [
    { id: 'transform-4', workspaceId, name: 'public', version: 4, params: { format: 'webp' }, owner: 'core', createdAt },
  ] });
  const blobStore = new InMemoryBlobStore();
  const decide = vi.fn<Route['deps']['access']['decide']>(async ({ idOrSlug }) =>
    ({ allowed: idOrSlug === record.slug, gated: false, record }));
  const resolveMediaRendition = vi.fn<Route['deps']['resolveMediaRendition']>(async () => ({ outcome: 'gone' }));
  const hash = vi.fn<Route['deps']['hash']>(input => input.bytes ? 'bytes-tag' : 'stored-tag');
  const sendMediaOriginalTrashed = vi.fn();
  const writeMediaOriginalReply = vi.fn<Route['deps']['writeMediaOriginalReply']>();
  const parseRangeHeader = vi.fn<Route['deps']['parseRangeHeader']>(() => ({ kind: 'none' }));
  const deps: Route['deps'] = {
    workspaceId, access: { decide }, readEntitlement: async () => () => false,
    rendition: { createHash, mediaRepo, blobRepo: assetBlobRepo, renditionRepo, transformRepo, blobStore,
      imageTransformer: new InMemoryImageTransformer(), clock: { nowMs: () => Date.parse(createdAt) }, idGen: { newId: () => 'new-rendition' } },
    original: { mediaRepo, assetBlobRepo }, blobStore, resolveMediaRendition, hash, sendMediaOriginalTrashed, writeMediaOriginalReply,
    sanitizeOriginalBytes, parseRangeHeader, ImageTransformUnavailableError, ImageSourceCorruptError,
  };
  const facts: Route['facts'] = { assetId: 'coast-captions', transformSpec: 'public.v4', ifNoneMatch: () => undefined, range: () => undefined };

  async function storeOriginal(bytes: Uint8Array) {
    const { storageKey } = await blobStore.put({ workspaceId, sha256: record.source.sha256, bytes });
    await assetBlobRepo.save({ id: 'blob-7', workspaceId, sha256: record.source.sha256, storageKey,
      createdByPrincipal: 'fixture-editor', createdAt, status: 'active' });
  }
  async function storeRendition() {
    await renditionRepo.save({ id: 'rendition-4', workspaceId, assetId: 'asset-7', transformName: 'public',
      version: 4, storageKey: 'stored-rendition-key', createdAt });
  }
  return { deps, facts, record, decide, resolveMediaRendition, hash, sendMediaOriginalTrashed, writeMediaOriginalReply,
    parseRangeHeader, mediaRepo, storeOriginal, storeRendition };
}

it.each([
  { transformSpec: 'preview', error: 'malformed media rendition URL' },
  { transformSpec: 'public.v0', error: 'malformed transform version' },
])('rejects $transformSpec before looking up an asset', async ({ transformSpec, error }) => {
  const { deps, facts, decide } = mediaFixture();
  const { result, res } = responseFixture();
  await mediaRenditionRoute({ deps, facts: { ...facts, transformSpec }, res });
  expect(result).toEqual({ status: 400, body: { error }, headers: {}, ended: false });
  expect(decide).not.toHaveBeenCalled();
});

it('returns 304 for a stored public rendition without resolving or reading its bytes', async () => {
  const f = mediaFixture();
  await f.storeRendition();
  const { result, res } = responseFixture();
  await mediaRenditionRoute({ deps: f.deps, facts: { ...f.facts, ifNoneMatch: () => '"older", W/"stored-tag"' }, res });
  expect(f.decide).toHaveBeenCalledExactlyOnceWith({ idOrSlug: 'coast-captions', readEntitlement: f.deps.readEntitlement });
  expect(f.hash).toHaveBeenCalledExactlyOnceWith({ identity: '["source-sha","public",4,"stored-rendition-key"]' });
  expect(f.resolveMediaRendition).not.toHaveBeenCalled();
  expect(result).toEqual({ status: 304, headers: { 'Cache-Control': 'public, max-age=60', ETag: '"stored-tag"' }, body: undefined, ended: true });
});

it('serves unindexed SVG rendition bytes with a byte-derived ETag and inline hardening', async () => {
  const f = mediaFixture();
  const bytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
  f.resolveMediaRendition.mockResolvedValueOnce({ outcome: 'ok', bytes, contentType: 'image/svg+xml' });
  const { result, res } = responseFixture();
  await mediaRenditionRoute({ deps: f.deps, facts: f.facts, res });
  expect(f.resolveMediaRendition.mock.calls.map(([{ input }]) => input)).toEqual([
    { workspaceId: 'coast', assetId: 'coast-captions', transformName: 'public', version: 4 },
  ]);
  expect(f.hash).toHaveBeenCalledExactlyOnceWith({ identity: 'source-sha:public:4:', bytes });
  expect(result).toEqual({ status: 200, body: bytes, ended: false, headers: {
    'Cache-Control': 'public, max-age=60', 'Content-Type': 'image/svg+xml', ETag: '"bytes-tag"',
    'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox",
  } });
});

it('never negotiates or emits a public validator for a gated rendition even if its ETag matches', async () => {
  const f = mediaFixture();
  await f.storeRendition();
  f.decide.mockResolvedValueOnce({ allowed: true, gated: true, record: f.record });
  const bytes = Uint8Array.of(10, 20, 30);
  f.resolveMediaRendition.mockResolvedValueOnce({ outcome: 'ok', bytes, contentType: 'image/webp' });
  const { result, res } = responseFixture();
  await mediaRenditionRoute({ deps: f.deps, facts: { ...f.facts, ifNoneMatch: () => '"stored-tag"' }, res });
  expect(f.hash).not.toHaveBeenCalled();
  expect(result).toEqual({ status: 200, body: bytes, ended: false,
    headers: { 'Cache-Control': 'private, no-store', 'Content-Type': 'image/webp' } });
});

it('writes a non-cacheable 410 for a gone rendition', async () => {
  const f = mediaFixture();
  const { result, res } = responseFixture();
  await mediaRenditionRoute({ deps: f.deps, facts: f.facts, res });
  expect(result).toEqual({ status: 410, headers: { 'Cache-Control': 'no-store' }, body: undefined, ended: true });
});

it.each([
  { error: new ImageTransformUnavailableError({ message: 'image codec unavailable' }), status: 503, message: 'Image resizing is unavailable. Reload the page or ask the site owner to check image processing. (error ERR-1111-1111-1111-0001)', headers: { 'Cache-Control': 'no-store' }, recorded: 1 },
  { error: new ImageSourceCorruptError({ message: 'private decoder detail' }), status: 422, message: 'source image could not be processed', headers: { 'Cache-Control': 'no-store' }, recorded: 0 },
  { error: new Error('private storage detail'), status: 500, message: 'internal error', headers: {}, recorded: 0 },
])('maps a rendition failure to a $status response', async ({ error, status, message, headers, recorded }) => {
  const f = mediaFixture();
  f.resolveMediaRendition.mockRejectedValueOnce(error);
  const { result, res } = responseFixture();
  const { reporter, reports } = createRecordingReporter({ ids: ['ERR-1111-1111-1111-0001'], iso: '2026-01-01T00:00:00.000Z' });
  await mediaRenditionRoute({ deps: { ...f.deps, reporter }, facts: f.facts, res });
  expect(result).toEqual({ status, headers, body: { error: message }, ended: false });
  expect(reports).toHaveLength(recorded);
});

it('reads stored captions by slug and serves the requested range based on sniffed bytes', async () => {
  const f = mediaFixture();
  const bytes = new TextEncoder().encode('WEBVTT\n\n00:00.000 --> 00:01.000\nCoast\n');
  await f.storeOriginal(bytes);
  f.parseRangeHeader.mockReturnValueOnce({ kind: 'range', start: 0, end: 5 });
  const { res } = responseFixture();
  await mediaOriginalVideoRoute({ deps: f.deps, facts: { ...f.facts, range: () => 'bytes=0-5' }, res });
  expect(f.parseRangeHeader).toHaveBeenCalledExactlyOnceWith({ header: 'bytes=0-5', totalLength: bytes.length });
  expect(f.writeMediaOriginalReply).toHaveBeenCalledExactlyOnceWith({ status: 206, headers: [
    ['X-Content-Type-Options', 'nosniff'], ['Content-Security-Policy', "default-src 'none'; sandbox"],
    ['Cross-Origin-Resource-Policy', 'same-origin'], ['Cache-Control', 'private, no-store'], ['Content-Type', 'text/vtt'],
    ['Accept-Ranges', 'bytes'], ['Content-Range', `bytes 0-5/${bytes.length}`],
  ], body: new TextEncoder().encode('WEBVTT') });
});

function videoBox(type: string, payload: Buffer): Buffer {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(header.length + payload.length);
  header.write(type, 4, 'latin1');
  return Buffer.concat([header, payload]);
}

it.each(['isom', 'qt  ', 'M4V '])('clears public %j container location tags without shifting the sample data', async brand => {
  const f = mediaFixture();
  const location = '+37.4219-122.0840/';
  const tags = videoBox('udta', videoBox('©xyz', Buffer.from(location)));
  const samples = videoBox('mdat', Buffer.of(4, 8, 15, 16, 23, 42));
  const header = videoBox('ftyp', Buffer.concat([Buffer.from(brand), Buffer.alloc(4), Buffer.from(brand)]));
  const bytes = Buffer.concat([header, videoBox('moov', tags), samples]);
  await f.storeOriginal(bytes);
  const { res } = responseFixture();
  await mediaOriginalVideoRoute({ deps: f.deps, facts: f.facts, res });
  const reply = f.writeMediaOriginalReply.mock.calls[0]?.[0];
  expect(reply?.status).toBe(200);
  const body = Buffer.from(reply?.body ?? []);
  expect(body.length).toBe(bytes.length);
  expect(body.subarray(-samples.length)).toEqual(samples);
  expect(body.includes(Buffer.from(location))).toBe(false);
  expect(bytes.includes(Buffer.from(location))).toBe(true);

  const start = bytes.indexOf(location);
  const end = start + location.length - 1;
  f.parseRangeHeader.mockReturnValueOnce({ kind: 'range', start, end });
  await mediaOriginalVideoRoute({ deps: f.deps, facts: { ...f.facts, range: () => `bytes=${start}-${end}` }, res });
  expect(f.writeMediaOriginalReply.mock.calls[1]?.[0]).toMatchObject({ status: 206, body: new Uint8Array(location.length) });
});

function webmElement(id: string, payload: Buffer): Buffer {
  return Buffer.concat([Buffer.from(id, 'hex'), Buffer.of(0x80 + payload.length), payload]);
}

it('clears WebM tags after a streaming cluster without shifting the following cues', async () => {
  const f = mediaFixture();
  const location = Buffer.from('+37.4219-122.0840/');
  const ebmlHeader = Buffer.from('1a45dfa3874282847765626d', 'hex');
  const unknownSegmentAndCluster = Buffer.from('18538067ff1f43b675ffe78100', 'hex');
  const name = webmElement('45a3', Buffer.from('LOCATION'));
  const value = webmElement('4487', location);
  const tag = webmElement('7373', Buffer.concat([webmElement('63c0', Buffer.alloc(0)), webmElement('67c8', Buffer.concat([name, value]))]));
  const tags = webmElement('1254c367', tag);
  const cues = Buffer.from('1c53bb6b80', 'hex');
  const source = Buffer.concat([ebmlHeader, unknownSegmentAndCluster, tags, cues]);
  await f.storeOriginal(source);
  const { res } = responseFixture();
  await mediaOriginalVideoRoute({ deps: f.deps, facts: f.facts, res });
  const reply = f.writeMediaOriginalReply.mock.calls[0]?.[0];
  expect(reply?.status).toBe(200);
  const body = Buffer.from(reply?.body ?? []);
  expect(body.length).toBe(source.length);
  expect(body.subarray(-cues.length)).toEqual(cues);
  expect(body.includes(location)).toBe(false);
  expect(source.includes(location)).toBe(true);
});

it('does not serve a public original for unsupported bytes even if the media record exists', async () => {
  const f = mediaFixture();
  await f.storeOriginal(new TextEncoder().encode('not a supported inline format'));
  const { result, res } = responseFixture();
  await mediaOriginalVideoRoute({ deps: f.deps, facts: f.facts, res });
  expect(result).toEqual({ status: 404, headers: { 'Cache-Control': 'private, no-store' },
    body: { error: 'video rendition not found' }, ended: false });
  expect(f.writeMediaOriginalReply).not.toHaveBeenCalled();
});

it.each([
  ['image/jpeg', [0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]],
  ['image/png', [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]],
  ['image/gif', [...new TextEncoder().encode('GIF89a')]],
  ['image/webp', [...new TextEncoder().encode('RIFF\0\0\0\0WEBPVP8 ')]],
  ['image/avif', [0, 0, 0, 0x1c, ...new TextEncoder().encode('ftypavif')]],
])('answers 404 for a stored %s original, which is public only as a processed copy', async (_contentType, signature) => {
  const f = mediaFixture();
  await f.storeOriginal(Uint8Array.from(signature));
  const { result, res } = responseFixture();
  await mediaOriginalVideoRoute({ deps: f.deps, facts: f.facts, res });
  expect(result).toEqual({ status: 404, headers: { 'Cache-Control': 'private, no-store' },
    body: { error: 'video rendition not found' }, ended: false });
  expect(f.writeMediaOriginalReply).not.toHaveBeenCalled();
});

it('routes trashed originals through the host writer without loading the source', async () => {
  const f = mediaFixture();
  await f.mediaRepo.save({ ...f.record, status: 'trashed' });
  const { res } = responseFixture();
  await mediaOriginalVideoRoute({ deps: f.deps, facts: f.facts, res });
  expect(f.sendMediaOriginalTrashed).toHaveBeenCalledExactlyOnceWith();
  expect(f.writeMediaOriginalReply).not.toHaveBeenCalled();
});

it('reports an original with missing stored bytes as an internal failure', async () => {
  const f = mediaFixture();
  const { result, res } = responseFixture();
  await mediaOriginalVideoRoute({ deps: f.deps, facts: f.facts, res });
  expect(result).toEqual({ status: 500, headers: {}, body: { error: 'internal error' }, ended: false });
  expect(f.writeMediaOriginalReply).not.toHaveBeenCalled();
});

it('binds the member check and adapted rendition writer to the current request', async () => {
  const f = mediaFixture();
  const request = { cookie: 'member-session' };
  const { result, res: response } = responseFixture();
  const context = { plan: 'supporter' };
  const memberAccess = { minimum: 'supporter' };
  const resolveContext = vi.fn(async () => context);
  const decide = vi.fn(() => ({ allowed: true }));
  const resolvePostMemberAccess = vi.fn(() => memberAccess);
  const readSessionToken = vi.fn(({ request }: { request: { cookie: string } }) => request.cookie);
  const accessDeps: Parameters<Parameters<typeof createPublicMediaHandlers>[0]['createRenditionAccess']>[0] = {
    workspaceId: 'coast', cache: new Map(), nowMs: () => 10, findMedia: async () => f.record,
    readEntries: async () => [], readRetiredSlugs: async () => [], readWidgetRows: undefined, isGated: () => true,
  };
  const gatedAccess = vi.fn<Route['deps']['access']['decide']>(async ({ readEntitlement }) => ({
    allowed: (await readEntitlement({}))({ entry: { memberAccessJson: '{"plan":"supporter"}' } }),
    gated: true, record: f.record,
  }));
  const createRenditionAccess = vi.fn(() => ({ decide: gatedAccess }));
  const handlers = createPublicMediaHandlers({ deps: f.deps, accessDeps, createRenditionAccess,
    createMemberAccessResolver: () => ({ resolveContext, decide }), readSessionToken,
    nowIso: () => '2026-01-02T00:00:00Z', resolvePostMemberAccess,
    writer: { status: ({ response, code }) => { response.status(code); }, set: ({ response, name, value }) => { response.set(name, value); },
      json: ({ response, body }) => { response.json(body); }, end: ({ response }) => { response.end(); },
      send: ({ response, bytes }) => { response.send(bytes); } } satisfies Parameters<typeof createPublicMediaHandlers<unknown, unknown, unknown, Route['res']>>[0]['writer'],
    sendMediaOriginalTrashed: vi.fn(), writeMediaOriginalReply: vi.fn(),
  });
  const bytes = Uint8Array.of(5, 9);
  f.resolveMediaRendition.mockResolvedValueOnce({ outcome: 'ok', contentType: 'image/webp', bytes });
  await handlers.rendition.handle({ request, response, params: { assetId: 'coast-captions', transformSpec: 'public.v4' },
    ifNoneMatch: () => undefined, range: () => undefined });
  expect(createRenditionAccess).toHaveBeenCalledExactlyOnceWith(accessDeps);
  expect(readSessionToken).toHaveBeenCalledExactlyOnceWith({ request });
  expect(resolveContext).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'coast', sessionToken: 'member-session', nowIso: '2026-01-02T00:00:00Z' });
  expect(resolvePostMemberAccess).toHaveBeenCalledExactlyOnceWith({ raw: '{"plan":"supporter"}' });
  expect(decide).toHaveBeenCalledExactlyOnceWith({ access: memberAccess, context });
  expect(result).toEqual({ status: 200, headers: { 'Cache-Control': 'private, no-store', 'Content-Type': 'image/webp' }, body: bytes, ended: false });
});

it.each(['stripped', 'unavailable', 'failed'] as const)('reports the public video copy result %s to the host', async status => {
  const f = mediaFixture();
  const header = videoBox('ftyp', Buffer.from('isom0000isom'));
  const bytes = Buffer.concat([header, videoBox('mdat', Buffer.of(1))]);
  const copy = Buffer.concat([header, videoBox('mdat', Buffer.of(2))]);
  await f.storeOriginal(bytes);
  const report = vi.fn();
  f.deps.videoCopy = { report, strip: async () => {
    if (status === 'failed') throw new Error('remux failed');
    return status === 'stripped' ? { status, bytes: copy } : { status };
  } };
  await mediaOriginalVideoRoute({ deps: f.deps, facts: f.facts, res: responseFixture().res });
  expect(report).toHaveBeenCalledWith({ assetId: f.facts.assetId, status });
  expect(Buffer.from(f.writeMediaOriginalReply.mock.calls[0]![0].body!)).toEqual(status === 'stripped' ? copy : bytes);
});

it.each(['stripped', 'failed'] as const)('shares one %s video across range and conditional requests', async outcome => {
  const f = mediaFixture();
  const header = videoBox('ftyp', Buffer.from('isom0000isom'));
  const original = Buffer.concat([header, videoBox('mdat', Buffer.of(1, 2, 3))]);
  const remuxed = Buffer.concat([header, videoBox('mdat', Buffer.of(5, 6, 7, 8, 9))]);
  const expected = outcome === 'failed' ? original : remuxed;
  const etag = `"${createHash('sha256').update(expected).digest('hex')}"`;
  const start = original.length - 2;
  const strip = vi.fn(async () => {
    if (outcome === 'failed') throw new Error('remux failed');
    return { status: 'stripped' as const, bytes: remuxed };
  });
  f.deps.videoCopy = { strip };
  f.hash.mockImplementation(({ bytes }) => createHash('sha256').update(bytes!).digest('hex'));
  await f.storeOriginal(original);
  f.parseRangeHeader.mockReturnValue({ kind: 'range', start, end: start + 1 });
  const request = async (validator?: string) => {
    const { res, result } = responseFixture();
    const facts = { ...f.facts, range: () => `bytes=${start}-${start + 1}`, ifNoneMatch: () => validator };
    await mediaOriginalVideoRoute({ deps: f.deps, facts, res });
    return result;
  };
  const responses = await Promise.all(Array.from({ length: 10 }, () => request()));
  for (const response of responses) expect(response.headers.ETag).toBe(etag);
  expect(await request('"stale"')).toMatchObject({ headers: { ETag: etag } });
  expect(await request(etag)).toMatchObject({ status: 304, ended: true, headers: { ETag: etag } });
  expect(strip).toHaveBeenCalledTimes(1);
  expect(f.writeMediaOriginalReply).toHaveBeenCalledTimes(11);
  for (const [reply] of f.writeMediaOriginalReply.mock.calls) {
    expect(reply.status).toBe(206);
    expect(Buffer.from(reply.body!)).toEqual(expected.subarray(start, start + 2));
    expect(reply.headers).toContainEqual(['Content-Range', `bytes ${start}-${start + 1}/${expected.length}`]);
  }
});

it('limits concurrent jobs across different digests and reuses each completed result', async () => {
  const { PublicVideoCopies } = await import('../../../../../media/public-video-store.js');
  const videos = new PublicVideoCopies();
  let active = 0;
  let peak = 0;
  const strip = vi.fn(async ({ bytes }: { bytes: Uint8Array }) => {
    peak = Math.max(peak, ++active);
    await new Promise<void>(resolve => setImmediate(resolve));
    active--;
    return { status: 'stripped' as const, bytes };
  });
  const request = (digest: string) => videos.resolve({
    digest, sniffed: 'video/mp4', bytes: Buffer.from(digest), options: { strip }, hash: () => digest,
  });
  const digests = ['first', 'second', 'third', 'fourth'];
  const copies = await Promise.all(digests.map(request));
  expect(peak).toBe(2);
  expect(await Promise.all(digests.map(request))).toEqual(copies);
  expect(strip).toHaveBeenCalledTimes(digests.length);
});
