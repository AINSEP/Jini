import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'vitest';
import { replaceMediaFile, type MediaFileReplacementRepoPort } from '../replace-media-file.js';
import { uploadMedia } from '../media-service.js';
import { InMemoryMediaRepo, InMemoryAssetBlobRepo, InMemoryAssetRenditionRepo } from '../repo.memory.js';
import { InMemoryBlobStore } from '../blob-store.memory.js';
import { sanitizeSvg } from '../sanitize-svg.js';

async function fixture() {
  let ids = 0;
  const switches: unknown[] = [];
  let applied = true;
  const mediaRepo: MediaFileReplacementRepoPort = Object.assign(new InMemoryMediaRepo({}), {
    replaceFileIfVersion: async (input: unknown) => { switches.push(input); return { applied }; },
    saveRenditionIfSource: async () => ({ applied: true }),
  });
  const deps = {
    workspaceId: 'workspace', createHash, clock: { nowMs: () => Date.parse('2026-10-17T00:00:00Z') },
    idGen: { newId: () => `id-${++ids}` }, mediaRepo, assetBlobRepo: new InMemoryAssetBlobRepo({}),
    blobStore: new InMemoryBlobStore(), mediaContentTypeStore: { set: async (_input: unknown) => {} },
  };
  const { media } = await uploadMedia({ deps: { ...deps, blobRepo: deps.assetBlobRepo, renditionRepo: new InMemoryAssetRenditionRepo({}) },
    input: { workspaceId: deps.workspaceId, filename: 'original.png', bytes: new Uint8Array([1]), contentType: 'image/png', createdByPrincipal: 'creator' } });
  return { deps, media, switches, conflict: () => { applied = false; } };
}

test('stages a new blob and delegates the atomic source switch without creating a new identity', async () => {
  const f = await fixture();
  const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
  const saved = await replaceMediaFile({ deps: f.deps, media: f.media, bytes, contentType: 'image/png', principalId: 'owner',
    provenance: { kind: 'url', url: 'https://user:secret@example.com/new.jpg?token=secret#private' } });
  assert.ok(saved);
  assert.deepEqual(saved, { ...f.media, source: { sha256: saved.source.sha256, contentType: 'image/jpeg',
    provenance: { kind: 'url', url: 'https://example.com/new.jpg' } }, version: f.media.version + 1 });
  assert.notEqual(saved.source.sha256, f.media.source.sha256);
  const blob = await f.deps.assetBlobRepo.findByHash({ workspaceId: f.deps.workspaceId, sha256: saved.source.sha256 });
  assert.ok(blob);
  assert.deepEqual(await f.deps.blobStore.get({ storageKey: blob.storageKey }), bytes);
  assert.equal(blob.createdByPrincipal, 'owner');
  assert.equal(saved.createdBy, 'creator');
  const switchInput = f.switches[0] as { originalRenditionId: string };
  assert.ok(switchInput.originalRenditionId);
  assert.notEqual(switchInput.originalRenditionId, f.media.id);
  assert.deepEqual(f.switches, [{ workspaceId: f.deps.workspaceId, id: f.media.id, ifVersion: f.media.version,
    sha256: blob.sha256, contentType: 'image/jpeg', provenance: { kind: 'url', url: 'https://example.com/new.jpg' },
    storageKey: blob.storageKey, originalRenditionId: switchInput.originalRenditionId, updatedAt: f.media.updatedAt }]);
  assert.equal((await f.deps.mediaRepo.list({ workspaceId: f.deps.workspaceId })).length, 1);
});

test('a CAS conflict retains old bytes and stages new bytes for normal orphan collection', async () => {
  const f = await fixture(); f.conflict();
  const result = await replaceMediaFile({ deps: f.deps, media: f.media, bytes: new Uint8Array([2]), contentType: 'image/png', principalId: 'owner' });
  assert.equal(result, null);
  assert.deepEqual(await f.deps.mediaRepo.findById({ workspaceId: f.deps.workspaceId, id: f.media.id }), f.media);
  assert.equal((await f.deps.assetBlobRepo.list({ workspaceId: f.deps.workspaceId })).length, 2);
  const old = await f.deps.assetBlobRepo.findByHash({ workspaceId: f.deps.workspaceId, sha256: f.media.source.sha256 });
  assert.deepEqual(await f.deps.blobStore.get({ storageKey: old!.storageKey }), new Uint8Array([1]));
});

test('empty and oversized replacement bytes cannot reach blob staging or the source switch', async () => {
  const f = await fixture();
  for (const bytes of [new Uint8Array(), new Uint8Array(3)]) {
    await assert.rejects(replaceMediaFile({ deps: f.deps, media: f.media, bytes, contentType: 'image/png', principalId: 'owner' }, { maxUploadBytes: 2 }), /empty or exceeds/);
  }
  assert.equal((await f.deps.assetBlobRepo.list({ workspaceId: f.deps.workspaceId })).length, 1);
  assert.deepEqual(f.switches, []);
});

test('replacement reuses existing bytes and resurrects their tombstoned blob under the GC lock', async () => {
  const f = await fixture();
  const bytes = new Uint8Array([2, 3]);
  const first = await replaceMediaFile({ deps: f.deps, media: f.media, bytes, contentType: 'image/png', principalId: 'owner' });
  const key = { workspaceId: f.deps.workspaceId, sha256: first!.source.sha256 };
  const blob = (await f.deps.assetBlobRepo.findByHash(key))!;
  await f.deps.assetBlobRepo.save({ ...blob, status: 'tombstoned', tombstonedAt: f.media.updatedAt });
  f.deps.blobStore.put = async () => { assert.fail('deduplicated replacement must not rewrite shared bytes'); };
  const second = await replaceMediaFile({ deps: f.deps, media: f.media, bytes, contentType: 'image/png', principalId: 'other' });
  assert.equal(second!.source.sha256, first!.source.sha256);
  assert.deepEqual(await f.deps.assetBlobRepo.findByHash(key), { ...blob, status: 'active', tombstonedAt: undefined });
});

test('SVG replacement uses the upload sanitizer before hashing and persistence', async () => {
  const f = await fixture();
  const bytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(1)</script><rect width="10" height="10"/></svg>');
  const saved = await replaceMediaFile({ deps: f.deps, media: f.media, bytes, contentType: 'image/svg+xml', principalId: 'owner' });
  const blob = (await f.deps.assetBlobRepo.findByHash({ workspaceId: f.deps.workspaceId, sha256: saved!.source.sha256 }))!;
  const stored = new TextDecoder().decode(await f.deps.blobStore.get({ storageKey: blob.storageKey }));
  assert.doesNotMatch(stored, /script|onload|alert/);
  assert.match(stored, /rect/);
});

test('a document asset never has its bytes replaced, so its immutable filename keeps describing them', async () => {
  const f = await fixture();
  await assert.rejects(
    replaceMediaFile({ deps: f.deps, media: { ...f.media, kind: 'document' }, bytes: new Uint8Array([2]), contentType: 'application/pdf', principalId: 'owner' }),
    /document file replacement is unavailable/,
  );
  assert.deepEqual(f.switches, []);
});

test('an SVG that grows past the cap during sanitizing is refused after sanitizing, before staging', async () => {
  const f = await fixture();
  // A bare ">" in text is legal XML but serializes back as "&gt;", so the sanitized bytes are longer.
  const source = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><text>>>>></text></svg>');
  await assert.rejects(
    replaceMediaFile({ deps: f.deps, media: f.media, bytes: source, contentType: 'image/svg+xml', principalId: 'owner' }, { maxUploadBytes: source.byteLength }),
    /sanitized file exceeds the upload size cap/,
  );
  assert.equal((await f.deps.assetBlobRepo.list({ workspaceId: f.deps.workspaceId })).length, 1);
  assert.deepEqual(f.switches, []);
});

test('published metadata reaches the same atomic switch and preserves destination identity', async () => {
  const f = await fixture();
  const metadata = {
    title: 'Published title', slug: 'published-slug', alt: 'Published alt', caption: 'Published caption',
    credit: 'Published credit', width: 320, height: 240, cssClass: 'published-image',
    htmlAttributes: 'loading="lazy"', status: 'active' as const,
  };
  const saved = await replaceMediaFile({ deps: f.deps, media: f.media, bytes: new Uint8Array([2]),
    contentType: 'image/png', principalId: 'publisher', metadata });
  assert.ok(saved);
  assert.deepEqual(saved, { ...f.media, ...metadata, source: saved.source,
    updatedAt: f.media.updatedAt, version: f.media.version + 1 });
  assert.deepEqual((f.switches[0] as { metadata: unknown }).metadata, metadata);
  assert.equal(saved.id, f.media.id);
  assert.equal(saved.workspaceId, f.media.workspaceId);
  assert.equal(saved.createdBy, f.media.createdBy);
  assert.equal(saved.createdAt, f.media.createdAt);
  assert.equal(f.switches.length, 1);
});

test('missing atomic replacement capability refuses before staging bytes or blob records', async () => {
  const f = await fixture();
  delete f.deps.mediaRepo.replaceFileIfVersion;
  f.deps.blobStore.put = async () => assert.fail('unsupported replacement must not stage bytes');
  f.deps.assetBlobRepo.save = async () => assert.fail('unsupported replacement must not stage blob records');
  await assert.rejects(replaceMediaFile({ deps: f.deps, media: f.media, bytes: new Uint8Array([2]),
    contentType: 'image/png', principalId: 'publisher' }), /replacement.*unavailable|atomic.*replacement/i);
  assert.equal((await f.deps.assetBlobRepo.list({ workspaceId: f.deps.workspaceId })).length, 1);
  assert.deepEqual(f.switches, []);
});

test('expected source hash is checked after SVG sanitizing and before staging', async () => {
  const f = await fixture();
  const bytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><rect width="10" height="10"/></svg>');
  const expectedSha256 = createHash('sha256').update(bytes).digest('hex');
  f.deps.blobStore.put = async () => assert.fail('a sanitized hash mismatch must not stage bytes');
  f.deps.assetBlobRepo.save = async () => assert.fail('a sanitized hash mismatch must not stage blob records');
  await assert.rejects(replaceMediaFile({ deps: f.deps, media: f.media, bytes,
    contentType: 'image/svg+xml', principalId: 'publisher', expectedSha256 }), /hash|sha256/i);
  assert.equal((await f.deps.assetBlobRepo.list({ workspaceId: f.deps.workspaceId })).length, 1);
  assert.deepEqual(f.switches, []);
});

test('expected sanitized hash authorizes the exact bytes passed to the atomic switch', async () => {
  const f = await fixture();
  const bytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><rect width="10" height="10"/></svg>');
  const sanitized = await sanitizeSvg({ bytes });
  const expectedSha256 = createHash('sha256').update(sanitized).digest('hex');
  const saved = await replaceMediaFile({ deps: f.deps, media: f.media, bytes,
    contentType: 'image/svg+xml', principalId: 'publisher', expectedSha256 });
  assert.ok(saved);
  assert.equal(saved.source.sha256, expectedSha256);
  assert.equal((f.switches[0] as { sha256: string }).sha256, expectedSha256);
  const blob = await f.deps.assetBlobRepo.findByHash({ workspaceId: f.deps.workspaceId, sha256: expectedSha256 });
  assert.ok(blob);
  assert.deepEqual(await f.deps.blobStore.get({ storageKey: blob.storageKey }), sanitized);
});

for (const conflict of [false, true]) {
  test(`content type belongs to the atomic replacement adapter when CAS ${conflict ? 'refuses' : 'applies'}`, async () => {
    const f = await fixture();
    if (conflict) f.conflict();
    f.deps.mediaContentTypeStore.set = async () => assert.fail('replacement must not write content type outside its atomic switch');
    const saved = await replaceMediaFile({ deps: f.deps, media: f.media, bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
      contentType: 'image/png', principalId: 'publisher' });
    assert.equal(saved === null, conflict);
    assert.equal((f.switches[0] as { contentType: string }).contentType, 'image/jpeg');
    assert.equal(f.switches.length, 1);
  });
}

test('private submitted files cannot be replaced through the public media lifecycle', async () => {
  const f = await fixture();
  await assert.rejects(replaceMediaFile({ deps: f.deps, media: { ...f.media, source: { ...f.media.source, private: true } }, bytes: Uint8Array.of(2), contentType: 'image/png', principalId: 'owner' }), /private.*replacement/i);
  assert.deepEqual(f.switches, []);
});

test('publishing already-sanitized SVG bytes preserves the reviewed hash after a second sanitize', async () => {
  const f = await fixture();
  const bytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><style>.a{fill:red}</style><text class="a">a &amp; b &gt;</text></svg>');
  const sanitized = await sanitizeSvg({ bytes });
  const expectedSha256 = createHash('sha256').update(sanitized).digest('hex');
  const saved = await replaceMediaFile({ deps: f.deps, media: f.media, bytes: sanitized,
    contentType: 'image/svg+xml', principalId: 'publisher', expectedSha256 });
  assert.equal(saved!.source.sha256, expectedSha256);
  const blob = (await f.deps.assetBlobRepo.findByHash({ workspaceId: f.deps.workspaceId, sha256: expectedSha256 }))!;
  assert.deepEqual(await f.deps.blobStore.get({ storageKey: blob.storageKey }), sanitized);
});

test('upload and replacement reject conflicting bytes and oversized raster headers', async () => {
  const f = await fixture();
  const png = Buffer.from('89504e470d0a1a0a0000000d494844520001000000010000080600000000000000', 'hex');
  for (const [contentType, reason] of [['image/jpeg', /does not match/], ['image/png', /pixels/]] as const) {
    await assert.rejects(uploadMedia({ deps: { ...f.deps, blobRepo: f.deps.assetBlobRepo, renditionRepo: new InMemoryAssetRenditionRepo({}) }, input: { workspaceId: f.deps.workspaceId, filename: 'photo.png',
      bytes: png, contentType, createdByPrincipal: 'creator' } }), reason);
    await assert.rejects(replaceMediaFile({ deps: f.deps, media: f.media, bytes: png, contentType, principalId: 'owner' }), reason);
  }
});
