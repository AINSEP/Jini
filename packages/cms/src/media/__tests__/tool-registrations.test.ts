import { expectCommandConformance } from "../../__tests__/command-conformance.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "vitest";

import type { ToolExecutionContext } from "@jini-ai/core";

import { buildMediaRegistrations, type MediaToolDeps } from "../tool-registrations.js";
import { InMemoryAssetBlobRepo, InMemoryAssetRenditionRepo, InMemoryMediaRepo } from "../repo.memory.js";
import { InMemoryBlobStore } from "../blob-store.memory.js";
import { MEDIA_HTML_ATTRIBUTE_ALLOWED_NAMES } from "../html-attributes.js";
import type { MediaRecord } from "../types.js";
import { uploadMedia } from "../media-service.js";
import { ToolInputError } from "@jini-ai/core";

/**
 * Covers `media_upload_asset`'s {@link MediaToolDeps.recordUploadContentType} hook — the fix for the
 * defect where an asset uploaded through this tool never had ANY content type recorded anywhere
 * (`uploadMedia`/`AssetBlobRecord` deliberately carry no such field — see `media-service.ts`'s own
 * file header), unlike `media_generate_asset` and the HTTP admin upload route, both of which record
 * one through a host-owned content-type store. See this file's sibling `resolvePublicUrls` coverage
 * pattern (`buildMediaRegistrations`'s own header) for why this is another OPTIONAL, host-injected
 * hook rather than a hard dependency: a host with no such store must keep compiling and behaving
 * exactly as before (hook omitted -> never called -> `publicUrl`'s own precedent for "omitted stays
 * silent, no throw").
 */

const WORKSPACE_ID = "ws-media-tool-registrations";
const PRINCIPAL_ID = "principal-under-test";
const NOW = "2026-09-02T00:00:00.000Z";

function executionContext(input: Record<string, unknown>): ToolExecutionContext {
  return { executionId: "exec-1", principal: { id: PRINCIPAL_ID }, run: { id: "run-1" }, input, signal: new AbortController().signal };
}

function fakeDeps(
  overrides: Partial<MediaToolDeps> = {}
): { deps: MediaToolDeps; mediaRepo: InMemoryMediaRepo; assetBlobRepo: InMemoryAssetBlobRepo; assetRenditionRepo: InMemoryAssetRenditionRepo } {
  const mediaRepo = new InMemoryMediaRepo({});
  const assetBlobRepo = new InMemoryAssetBlobRepo({});
  const assetRenditionRepo = new InMemoryAssetRenditionRepo({});
  let counter = 0;
  const deps: MediaToolDeps = {
    authorize: async () => ({ allowed: true, reason: "matched" }),
    workspaceId: WORKSPACE_ID,
    createHash, clock: { nowMs: () => Date.parse(NOW)},
    idGen: { newId: () => `id-${++counter}` },
    mediaRepo,
    assetBlobRepo,
    assetRenditionRepo,
    blobStore: new InMemoryBlobStore(),
    ...overrides,
  };
  return { deps, mediaRepo, assetBlobRepo, assetRenditionRepo };
}

// A real PNG signature so a future sniff-based assertion has genuine magic bytes to check, not an
// arbitrary string — mirrors `media-generation`'s own `FAKE_PNG_BYTES` convention, but with a real
// leading signature rather than an arbitrary string, since Defect 2's whole point is bytes vs.
// declared-string fidelity.
const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xde, 0xad, 0xbe, 0xef]);

test("media_upload_asset calls recordUploadContentType with the uploaded bytes and the saved media row, when the hook is provided", async () => {
  const recorded: Array<{ media: MediaRecord; bytes: Uint8Array }> = [];
  const { deps } = fakeDeps({
    recordUploadContentType: async (params) => {
      recorded.push(params);
    },
  });
  const registrations = buildMediaRegistrations(deps, { resolvePublicUrls: deps.resolvePublicUrls, recordUploadContentType: deps.recordUploadContentType, maxUploadBytes: deps.maxUploadBytes });
  const upload = registrations.find((r) => r.descriptor.id === "media_upload_asset");
  assert.ok(upload, "media_upload_asset must be wired");

  const result = (await upload.handler(
    executionContext({ dataBase64: PNG_BYTES.toString("base64"), filename: "logo.png", contentType: "image/png" })
  )) as { media: { id: string } };

  assert.equal(recorded.length, 1, "the hook must be called exactly once per upload");
  assert.equal(recorded[0]!.media.id, result.media.id, "the hook must receive the SAME media row the tool just saved");
  assert.deepEqual(Buffer.from(recorded[0]!.bytes), PNG_BYTES, "the hook must receive the exact uploaded bytes, not a re-derived or re-encoded copy");
});

test("media_upload_asset without the hook configured behaves exactly as before — no throw, upload still succeeds", async () => {
  const { deps } = fakeDeps(); // no recordUploadContentType at all
  const registrations = buildMediaRegistrations(deps, { resolvePublicUrls: deps.resolvePublicUrls, recordUploadContentType: deps.recordUploadContentType, maxUploadBytes: deps.maxUploadBytes });
  const upload = registrations.find((r) => r.descriptor.id === "media_upload_asset");
  assert.ok(upload);

  const result = (await upload.handler(
    executionContext({ dataBase64: PNG_BYTES.toString("base64"), filename: "logo.png", contentType: "image/png" })
  )) as { media: { id: string } };

  assert.ok(result.media.id, "upload must still succeed when no host has opted into content-type recording");
});

test("a hook that throws propagates — an upload must not be silently reported successful if recording the type fails", async () => {
  const { deps } = fakeDeps({
    recordUploadContentType: async () => {
      throw new Error("content-type store unavailable");
    },
  });
  const registrations = buildMediaRegistrations(deps, { resolvePublicUrls: deps.resolvePublicUrls, recordUploadContentType: deps.recordUploadContentType, maxUploadBytes: deps.maxUploadBytes });
  const upload = registrations.find((r) => r.descriptor.id === "media_upload_asset");
  assert.ok(upload);

  await assert.rejects(
    () => upload.handler(executionContext({ dataBase64: PNG_BYTES.toString("base64"), filename: "logo.png", contentType: "image/png" })),
    /content-type store unavailable/
  );
});

/**
 * Covers `MediaToolDeps.maxUploadBytes` (2026-09-21) — a host-supplied override of
 * `uploadMedia`'s own `DEFAULT_MAX_UPLOAD_BYTES` (10 MiB), forwarded from `media_upload_asset`'s
 * handler as `uploadMedia`'s third (`optional`) argument. Before this fix the handler called
 * `uploadMedia({ deps, input })` with no third argument at all, so every host's assistant upload
 * tool was hard-capped at 10 MiB regardless of what cap the host's own HTTP upload route enforced.
 */
const ELEVEN_MIB = 11 * 1024 * 1024;

test("media_upload_asset accepts a file over the 10 MiB default when the host supplies a higher maxUploadBytes cap", async () => {
  const { deps } = fakeDeps({ maxUploadBytes: 20 * 1024 * 1024 });
  const registrations = buildMediaRegistrations(deps, { resolvePublicUrls: deps.resolvePublicUrls, recordUploadContentType: deps.recordUploadContentType, maxUploadBytes: deps.maxUploadBytes });
  const upload = registrations.find((r) => r.descriptor.id === "media_upload_asset");
  assert.ok(upload, "media_upload_asset must be wired");

  const bigBytes = Buffer.alloc(ELEVEN_MIB, 0xab);
  const result = (await upload.handler(
    executionContext({ dataBase64: bigBytes.toString("base64"), filename: "big.png", contentType: "image/png" })
  )) as { media: { id: string } };

  assert.ok(result.media.id, "an 11 MiB upload must succeed once the host's maxUploadBytes cap is 20 MiB");
});

test("media_upload_asset still rejects a file over 10 MiB when the host supplies no maxUploadBytes cap (today's default, unchanged)", async () => {
  const { deps } = fakeDeps(); // no maxUploadBytes override
  const registrations = buildMediaRegistrations(deps, { resolvePublicUrls: deps.resolvePublicUrls, recordUploadContentType: deps.recordUploadContentType, maxUploadBytes: deps.maxUploadBytes });
  const upload = registrations.find((r) => r.descriptor.id === "media_upload_asset");
  assert.ok(upload);

  const bigBytes = Buffer.alloc(ELEVEN_MIB, 0xab);
  await assert.rejects(
    () => upload.handler(executionContext({ dataBase64: bigBytes.toString("base64"), filename: "big.png", contentType: "image/png" })),
    /That file is 11 MB; the limit is 10 MB\./
  );
});

test("a hook that throws AFTER uploadMedia() commits does not leave the media/rendition/blob rows orphaned", async () => {
  let uploadedMediaId: string | undefined;
  const { deps, mediaRepo, assetBlobRepo, assetRenditionRepo } = fakeDeps({
    recordUploadContentType: async (params) => {
      uploadedMediaId = params.media.id;
      throw new Error("content-type store unavailable");
    },
  });
  const registrations = buildMediaRegistrations(deps, { resolvePublicUrls: deps.resolvePublicUrls, recordUploadContentType: deps.recordUploadContentType, maxUploadBytes: deps.maxUploadBytes });
  const upload = registrations.find((r) => r.descriptor.id === "media_upload_asset");
  assert.ok(upload);

  await assert.rejects(
    () => upload.handler(executionContext({ dataBase64: PNG_BYTES.toString("base64"), filename: "logo.png", contentType: "image/png" })),
    /content-type store unavailable/
  );
  assert.ok(uploadedMediaId, "the hook must have run (and therefore uploadMedia() must have committed) before the throw");

  const sha256 = createHash("sha256").update(PNG_BYTES).digest("hex");

  assert.deepEqual(
    await mediaRepo.list({ workspaceId: WORKSPACE_ID }),
    [],
    "the media row uploadMedia() wrote must be rolled back when the post-upload hook fails"
  );

  assert.deepEqual(
    await assetRenditionRepo.listByAsset({ workspaceId: WORKSPACE_ID, assetId: uploadedMediaId! }),
    [],
    "the rendition row uploadMedia() wrote must be rolled back too"
  );

  const blob = await assetBlobRepo.findByHash({ workspaceId: WORKSPACE_ID, sha256 });
  assert.ok(
    blob === null || blob.status === "tombstoned",
    "the orphaned blob must be removed or tombstoned, never left 'active' with nothing pointing at it"
  );
});

/**
 * Covers `media_update_metadata`'s 2026-09-16 `cssClass`/`htmlAttributes` fields (item 1 — an
 * assistant can set a media asset's presentation, enforced through the same allowlist
 * `html-attributes.ts` gives the render path).
 */
async function seedAsset(deps: MediaToolDeps): Promise<string> {
  const registrations = buildMediaRegistrations(deps, { resolvePublicUrls: deps.resolvePublicUrls, recordUploadContentType: deps.recordUploadContentType, maxUploadBytes: deps.maxUploadBytes });
  const upload = registrations.find((r) => r.descriptor.id === "media_upload_asset");
  assert.ok(upload, "media_upload_asset must be wired");
  const result = (await upload.handler(
    executionContext({ dataBase64: PNG_BYTES.toString("base64"), filename: "logo.png", contentType: "image/png" })
  )) as { media: { id: string } };
  return result.media.id;
}

test("media_update_metadata writes htmlAttributes through the allowlist and returns it on the view", async () => {
  const { deps, mediaRepo } = fakeDeps();
  const mediaId = await seedAsset(deps);
  const registrations = buildMediaRegistrations(deps, { resolvePublicUrls: deps.resolvePublicUrls, recordUploadContentType: deps.recordUploadContentType, maxUploadBytes: deps.maxUploadBytes });
  const update = registrations.find((r) => r.descriptor.id === "media_update_metadata");
  assert.ok(update, "media_update_metadata must be wired");

  const result = (await update.handler(
    executionContext({ mediaId, htmlAttributes: "autoplay muted loop playsinline" })
  )) as { media: { htmlAttributes: string | null } };

  assert.equal(result.media.htmlAttributes, "autoplay muted loop playsinline");
  const row = await mediaRepo.findById({ workspaceId: WORKSPACE_ID, id: mediaId });
  assert.equal(row?.htmlAttributes, "autoplay muted loop playsinline");
});

test("media_update_metadata sets and clears a verified WebVTT track", async () => {
  const { deps, mediaRepo } = fakeDeps();
  const mediaId = await seedAsset(deps);
  const video = await mediaRepo.findById({ workspaceId: WORKSPACE_ID, id: mediaId });
  assert.ok(video);
  const trackId = "track";
  const sha256 = "a".repeat(64);
  await mediaRepo.save({ ...video, id: trackId, slug: "track", source: { ...video.source, sha256 } });
  const types = new Map([[video.source.sha256, "video/mp4"], [sha256, "text/vtt"]]);
  const update = tool(deps, "media_update_metadata", { listContentTypes: {
    getMany: async ({ workspaceId, sha256s }) => {
      assert.equal(workspaceId, WORKSPACE_ID);
      return new Map(sha256s.map(hash => [hash, types.get(hash)!]));
    },
  } });
  const captions = { assetId: trackId, srclang: "en", label: "English" };
  const set = await update.handler(executionContext({ mediaId, expectedVersion: video.version, captions })) as { media: MediaRecord };
  assert.deepEqual(set.media.captions, captions);
  await assert.rejects(update.handler(executionContext({ mediaId, captions: { ...captions, assetId: "missing" } })), /active WebVTT caption file/);
  assert.deepEqual((await mediaRepo.findById({ workspaceId: WORKSPACE_ID, id: mediaId }))?.captions, captions);
  const cleared = await update.handler(executionContext({ mediaId, expectedVersion: set.media.version, captions: null })) as { media: MediaRecord };
  assert.equal(cleared.media.captions, null);
});

test("media_update_metadata rejects an on* handler and writes nothing", async () => {
  const { deps, mediaRepo } = fakeDeps();
  const mediaId = await seedAsset(deps);
  const registrations = buildMediaRegistrations(deps, { resolvePublicUrls: deps.resolvePublicUrls, recordUploadContentType: deps.recordUploadContentType, maxUploadBytes: deps.maxUploadBytes });
  const update = registrations.find((r) => r.descriptor.id === "media_update_metadata");
  assert.ok(update);
  const before = await mediaRepo.findById({ workspaceId: WORKSPACE_ID, id: mediaId });

  await assert.rejects(() => update.handler(executionContext({ mediaId, htmlAttributes: 'onerror="x"' })), (error: unknown) => {
    const message = (error as Error).message;
    assert.match(message, /event handler attributes like 'onerror'/);
    assert.match(message, /"additionalProperties":false/);
    return true;
  });

  const after = await mediaRepo.findById({ workspaceId: WORKSPACE_ID, id: mediaId });
  assert.equal(after?.version, before?.version, "a rejected write must leave the row's version unchanged");
});

test("media_update_metadata sets and clears cssClass", async () => {
  const { deps, mediaRepo } = fakeDeps();
  const mediaId = await seedAsset(deps);
  const registrations = buildMediaRegistrations(deps, { resolvePublicUrls: deps.resolvePublicUrls, recordUploadContentType: deps.recordUploadContentType, maxUploadBytes: deps.maxUploadBytes });
  const update = registrations.find((r) => r.descriptor.id === "media_update_metadata");
  assert.ok(update);

  const set = (await update.handler(executionContext({ mediaId, cssClass: "hero wide" }))) as { media: { cssClass: string | null } };
  assert.equal(set.media.cssClass, "hero wide");

  const cleared = (await update.handler(executionContext({ mediaId, cssClass: "" }))) as { media: { cssClass: string | null } };
  assert.equal(cleared.media.cssClass, null);

  const row = await mediaRepo.findById({ workspaceId: WORKSPACE_ID, id: mediaId });
  assert.equal(row?.cssClass, null);
});

test("media_update_metadata publishes cssClass and htmlAttributes in its schema, naming every allowlisted attribute", async () => {
  const { deps } = fakeDeps();
  const registrations = buildMediaRegistrations(deps, { resolvePublicUrls: deps.resolvePublicUrls, recordUploadContentType: deps.recordUploadContentType, maxUploadBytes: deps.maxUploadBytes });
  const update = registrations.find((r) => r.descriptor.id === "media_update_metadata");
  assert.ok(update);

  const schema = update.descriptor.inputSchema as { properties: Record<string, { description?: string }> };
  assert.ok(schema.properties.cssClass, "cssClass must be published in the schema");
  assert.ok(schema.properties.htmlAttributes, "htmlAttributes must be published in the schema");
  for (const name of MEDIA_HTML_ATTRIBUTE_ALLOWED_NAMES) {
    assert.ok(schema.properties.htmlAttributes!.description?.includes(name), `htmlAttributes description must name '${name}'`);
  }
});

/**
 * Covers `media_update_metadata`'s 2026-09-16 `slug` field and every media tool view's new `slug`
 * field (owner report: the assistant said "media assets have no slug field at all", which was false
 * — `MediaRecord.slug` shipped 2026-09-07 but no tool view ever returned it).
 */
test("media tool views include the asset slug", async () => {
  const { deps } = fakeDeps();
  const mediaId = await seedAsset(deps);
  const registrations = buildMediaRegistrations(deps, { resolvePublicUrls: deps.resolvePublicUrls, recordUploadContentType: deps.recordUploadContentType, maxUploadBytes: deps.maxUploadBytes });
  const list = registrations.find((r) => r.descriptor.id === "media_list_assets");
  assert.ok(list);

  const result = (await list.handler(executionContext({}))) as { media: Array<{ id: string; slug: string }> };
  const row = result.media.find((m) => m.id === mediaId);
  assert.ok(row, "the seeded asset must appear in the list");
  assert.ok(row!.slug, "every media tool view must carry a non-empty slug");
});

test("media_update_metadata changes the slug", async () => {
  const { deps, mediaRepo } = fakeDeps();
  const mediaId = await seedAsset(deps);
  const registrations = buildMediaRegistrations(deps, { resolvePublicUrls: deps.resolvePublicUrls, recordUploadContentType: deps.recordUploadContentType, maxUploadBytes: deps.maxUploadBytes });
  const update = registrations.find((r) => r.descriptor.id === "media_update_metadata");
  assert.ok(update);

  const result = (await update.handler(executionContext({ mediaId, slug: "sample-commercial-edit" }))) as { media: { slug: string } };
  assert.equal(result.media.slug, "sample-commercial-edit");

  const row = await mediaRepo.findById({ workspaceId: WORKSPACE_ID, id: mediaId });
  assert.equal(row?.slug, "sample-commercial-edit");
});

test("media_update_metadata refuses a slug another asset already uses and writes nothing", async () => {
  const { deps, mediaRepo } = fakeDeps();
  const firstId = await seedAsset(deps);
  const secondId = await seedAsset(deps);
  const registrations = buildMediaRegistrations(deps, { resolvePublicUrls: deps.resolvePublicUrls, recordUploadContentType: deps.recordUploadContentType, maxUploadBytes: deps.maxUploadBytes });
  const update = registrations.find((r) => r.descriptor.id === "media_update_metadata");
  assert.ok(update);

  await update.handler(executionContext({ mediaId: firstId, slug: "taken-slug" }));
  const before = await mediaRepo.findById({ workspaceId: WORKSPACE_ID, id: secondId });

  await assert.rejects(
    () => update.handler(executionContext({ mediaId: secondId, slug: "taken-slug" })),
    /taken-slug.*already used/
  );

  const after = await mediaRepo.findById({ workspaceId: WORKSPACE_ID, id: secondId });
  assert.equal(after?.version, before?.version, "a refused slug conflict must leave the row's version unchanged");
});

function tool(deps: MediaToolDeps, id: string, optional: Parameters<typeof buildMediaRegistrations>[1] = {}) {
  const found = buildMediaRegistrations(deps, optional).find((r) => r.descriptor.id === id);
  assert.ok(found, `${id} must be wired`);
  return found;
}

test("m1: omitted list input uses the same empty Library and Media pages as an empty object", async () => {
  const { deps } = fakeDeps();
  const context = { ...executionContext({}), input: undefined };
  assert.deepEqual(await tool(deps, "library_list").handler(context), { documents: [], nextCursor: null });
  assert.deepEqual(await tool(deps, "media_list_assets").handler(context), { media: [], nextCursor: null });
});

test("m1: an unavailable document extractor returns the typed safe failure without invented install guidance", async () => {
  const { deps } = fakeDeps();
  const document = await seedDocument(deps, "guide.pdf", "%PDF-1.7\n%%EOF");
  assert.deepEqual(await tool(deps, "library_read").handler(executionContext({ documentId: document.id })), {
    untrusted: true, error: { code: "DOCUMENT_TEXT_UNAVAILABLE", message: "No document-text extractor is installed for this file's format; see install." },
  });
  assert.equal((await deps.mediaRepo.findById({ workspaceId: WORKSPACE_ID, id: document.id }))?.id, document.id);
});

test("m1: a legacy document without provenance keeps its metadata without inventing a source", async () => {
  const { deps, mediaRepo } = fakeDeps();
  const document = await seedDocument(deps, "legacy.txt", "Legacy text");
  const { provenance: _provenance, ...source } = document.source;
  await mediaRepo.remove({ workspaceId: WORKSPACE_ID, id: document.id });
  await mediaRepo.save({ ...document, source });
  const result = await tool(deps, "library_list").handler(executionContext({})) as { documents: unknown[]; nextCursor: string | null };
  assert.deepEqual(result, { documents: [{ id: document.id, title: "legacy", filename: "legacy.txt", originalFilename: "legacy.txt",
    contentType: "text/plain", byteSize: 11, createdAt: NOW, createdBy: "uploader", publicUrl: null }], nextCursor: null });
});

async function seedDocument(deps: MediaToolDeps, filename: string, body: string): Promise<MediaRecord> {
  const { media } = await uploadMedia({
    deps: { createHash, clock: deps.clock, idGen: deps.idGen, mediaRepo: deps.mediaRepo, blobRepo: deps.assetBlobRepo, renditionRepo: deps.assetRenditionRepo, blobStore: deps.blobStore },
    input: { workspaceId: WORKSPACE_ID, kind: "document", filename, contentType: "application/octet-stream", bytes: Buffer.from(body), createdByPrincipal: "uploader" },
  });
  return media;
}

test("library_list lists only active documents, with display filename, content type and stored byte size", async () => {
  const { deps } = fakeDeps();
  const guide = await seedDocument(deps, "guide.md", "# Guide\n");
  const trashed = await seedDocument(deps, "old.txt", "old");
  await tool(deps, "media_trash_asset").handler(executionContext({ mediaId: trashed.id }));
  await seedAsset(deps);
  const result = await tool(deps, "library_list").handler(executionContext({}));
  assert.deepEqual(result, { documents: [{
    id: guide.id, title: "guide", filename: "guide.md", originalFilename: "guide.md", contentType: "text/markdown",
    byteSize: 8, createdAt: NOW, createdBy: "uploader", publicUrl: null, source: { kind: 'upload' },
  }], nextCursor: null });
});

test("library_list reports an unknown byte size when the blob row is gone or the store cannot size blobs", async () => {
  const { deps, assetBlobRepo } = fakeDeps();
  const kept = await seedDocument(deps, "kept.md", "kept");
  const orphan = await seedDocument(deps, "orphan.md", "orphan");
  await assetBlobRepo.remove({ workspaceId: WORKSPACE_ID, sha256: orphan.source.sha256 });
  const sizes = (result: unknown) => (result as { documents: Array<{ id: string; byteSize: number | null }> }).documents.map((d) => [d.id, d.byteSize]);
  assert.deepEqual(sizes(await tool(deps, "library_list").handler(executionContext({}))), [[kept.id, 4], [orphan.id, null]]);
  const store = new InMemoryBlobStore();
  const unsized = { put: store.put.bind(store), putIfAbsent: store.putIfAbsent.bind(store), get: store.get.bind(store), exists: store.exists.bind(store), remove: store.remove.bind(store) };
  assert.deepEqual(sizes(await tool({ ...deps, blobStore: unsized }, "library_list").handler(executionContext({}))), [[kept.id, null], [orphan.id, null]]);
});

test("library_read returns a document's untrusted text, and a bad offset or unknown id is rejected with the tool schema attached", async () => {
  const { deps } = fakeDeps();
  const guide = await seedDocument(deps, "guide.md", "# Guide\n");
  const read = tool(deps, "library_read");
  const result = await read.handler(executionContext({ documentId: guide.id })) as { text: string; untrusted: boolean };
  assert.equal(result.text, "# Guide\n");
  assert.equal(result.untrusted, true);
  await assert.rejects(read.handler(executionContext({ documentId: guide.id, offset: "2" })), /offset must be a non-negative byte offset[\s\S]*Schema for 'library_read'/);
  await assert.rejects(read.handler(executionContext({ documentId: "missing" })), /document was not found[\s\S]*Schema for 'library_read'/);
});

test("media_trash_asset soft-deletes the asset and returns its trashed view", async () => {
  const { deps, mediaRepo } = fakeDeps();
  const mediaId = await seedAsset(deps);
  const result = await tool(deps, "media_trash_asset").handler(executionContext({ mediaId })) as { media: { id: string; status: string } };
  assert.equal(result.media.id, mediaId);
  assert.equal(result.media.status, "trashed");
  assert.equal((await mediaRepo.findById({ workspaceId: WORKSPACE_ID, id: mediaId }))?.status, "trashed");
});

test("media_upload_asset and media_update_metadata carry string text fields through; an update ignores non-string ones", async () => {
  const { deps, mediaRepo } = fakeDeps();
  const uploaded = await tool(deps, "media_upload_asset").handler(executionContext({
    dataBase64: PNG_BYTES.toString("base64"), filename: "logo.png", contentType: "image/png", alt: " Logo ", caption: "Cap", credit: "Me",
  })) as { media: { id: string; alt: string; caption: string; credit: string } };
  assert.deepEqual([uploaded.media.alt, uploaded.media.caption, uploaded.media.credit], ["Logo", "Cap", "Me"]);
  const updated = await tool(deps, "media_update_metadata").handler(executionContext({
    mediaId: uploaded.media.id, title: "Brand", alt: "Alt", caption: "New caption", credit: "Studio",
  })) as { media: { title: string; alt: string; caption: string; credit: string } };
  assert.deepEqual([updated.media.title, updated.media.alt, updated.media.caption, updated.media.credit], ["Brand", "Alt", "New caption", "Studio"]);
  const ignored = await tool(deps, "media_update_metadata").handler(executionContext({ mediaId: uploaded.media.id, title: 1, alt: null })) as { media: { title: string; alt: string } };
  assert.deepEqual([ignored.media.title, ignored.media.alt], ["Brand", "Alt"]);
  assert.equal((await mediaRepo.findById({ workspaceId: WORKSPACE_ID, id: uploaded.media.id }))?.credit, "Studio");
});

test("media views resolve publicUrl through the host's batch resolver and show unknown attribution as null", async () => {
  const { deps, mediaRepo } = fakeDeps();
  const mediaId = await seedAsset(deps);
  const seeded = await mediaRepo.findById({ workspaceId: WORKSPACE_ID, id: mediaId });
  const { createdBy: _createdBy, ...legacy } = seeded!;
  await mediaRepo.remove({ workspaceId: WORKSPACE_ID, id: mediaId });
  await mediaRepo.save(legacy);
  const batches: string[][] = [];
  const resolvePublicUrls = async ({ assets }: { assets: readonly MediaRecord[] }) => {
    batches.push(assets.map((asset) => asset.id));
    return new Map([[mediaId, `https://cdn.example/${mediaId}.png`]]);
  };
  const result = await tool(deps, "media_list_assets", { resolvePublicUrls }).handler(executionContext({})) as { media: Array<{ id: string; createdBy: string | null; publicUrl: string | null }> };
  assert.deepEqual(batches, [[mediaId]]);
  assert.deepEqual(result.media.map(({ id, createdBy, publicUrl }) => ({ id, createdBy, publicUrl })), [{ id: mediaId, createdBy: null, publicUrl: `https://cdn.example/${mediaId}.png` }]);
});

test("library_list shows unknown attribution as null and refuses to guess a type for a document row with no original filename", async () => {
  const { deps, mediaRepo } = fakeDeps();
  const guide = await seedDocument(deps, "guide.md", "# Guide\n");
  const { createdBy: _createdBy, ...unattributed } = guide;
  // Kind, filename and creator are preserved on save, so these legacy rows are seeded directly.
  const legacy = new InMemoryMediaRepo({}, { initialRows: [unattributed] });
  const listed = await tool({ ...deps, mediaRepo: legacy }, "library_list").handler(executionContext({})) as { documents: Array<{ createdBy: string | null }> };
  assert.deepEqual(listed.documents.map((d) => d.createdBy), [null]);
  const { originalFilename: _name, ...nameless } = guide;
  const broken = new InMemoryMediaRepo({}, { initialRows: [nameless] });
  await assert.rejects(tool({ ...deps, mediaRepo: broken }, "library_list").handler(executionContext({})), /document filename must be a plain filename/);
  assert.equal((await mediaRepo.list({ workspaceId: WORKSPACE_ID })).length, 1);
});

test("media_update_metadata passes description through to the record and returns it on the view", async () => {
  const { deps, mediaRepo } = fakeDeps();
  const mediaId = await seedAsset(deps);
  const registrations = buildMediaRegistrations(deps, { resolvePublicUrls: deps.resolvePublicUrls, recordUploadContentType: deps.recordUploadContentType, maxUploadBytes: deps.maxUploadBytes });
  const update = registrations.find((r) => r.descriptor.id === "media_update_metadata");
  assert.ok(update, "media_update_metadata must be wired");

  const result = (await update.handler(executionContext({ mediaId, description: "A brown dog asleep on a red sofa." }))) as { media: { description: string } };

  assert.equal(result.media.description, "A brown dog asleep on a red sofa.");
  assert.equal((await mediaRepo.findById({ workspaceId: WORKSPACE_ID, id: mediaId }))?.description, "A brown dog asleep on a red sofa.");
});

test("media_upload_asset stores a string description and ignores a non-string one", async () => {
  const { deps, mediaRepo } = fakeDeps();
  const upload = buildMediaRegistrations(deps, {}).find((r) => r.descriptor.id === "media_upload_asset");
  assert.ok(upload, "media_upload_asset must be wired");
  const described = (await upload.handler(executionContext({
    dataBase64: PNG_BYTES.toString("base64"), filename: "dog.png", contentType: "image/png", description: "A dog asleep on a sofa.",
  }))) as { media: { id: string } };
  const numeric = (await upload.handler(executionContext({
    dataBase64: Buffer.from([...PNG_BYTES, 1]).toString("base64"), filename: "cat.png", contentType: "image/png", description: 42,
  }))) as { media: { id: string } };
  assert.equal((await mediaRepo.findById({ workspaceId: WORKSPACE_ID, id: described.media.id }))?.description, "A dog asleep on a sofa.");
  const numericRow = await mediaRepo.findById({ workspaceId: WORKSPACE_ID, id: numeric.media.id });
  assert.ok(numericRow);
  assert.equal(Object.hasOwn(numericRow, "description"), false, "a non-string description is treated as omitted: no key is stored");
});

test.each([
  { state: "absent", description: undefined, expected: {} },
  { state: "cleared", description: "", expected: { description: "" } },
  { state: "written", description: "A rose garden.", expected: { description: "A rose garden." } },
])("upload, list and update preserve the $state description state in JSON", async ({ description, expected }) => {
  const { deps } = fakeDeps();
  const uploaded = await tool(deps, "media_upload_asset").handler(executionContext({ filename: "garden.png", contentType: "image/png",
    dataBase64: PNG_BYTES.toString("base64"), ...(description === undefined ? {} : { description }) })) as { media: Record<string, unknown> };
  const listed = await tool(deps, "media_list_assets").handler(executionContext({})) as { media: Array<Record<string, unknown>> };
  const updated = await tool(deps, "media_update_metadata").handler(executionContext({ mediaId: uploaded.media.id, caption: "Editorial caption" })) as { media: Record<string, unknown> };
  for (const view of [uploaded.media, listed.media[0]!, updated.media]) {
    assert.deepEqual(Object.hasOwn(view, "description") ? { description: view.description } : {}, expected);
    assert.equal(view.createdBy, PRINCIPAL_ID);
    assert.deepEqual(view.source, { kind: "upload" }, "upload provenance stays separate from the actor and description");
    assert.deepEqual(JSON.parse(JSON.stringify(view)), view);
  }
});

test("metadata tools use the observed version and expose a safe conflict after a human edit", async () => {
  const { deps, mediaRepo } = fakeDeps();
  const mediaId = await seedAsset(deps);
  const listed = await tool(deps, "media_list_assets").handler(executionContext({})) as { media: Array<{ version: number }> };
  const expectedVersion = listed.media[0]!.version;
  await tool(deps, "media_update_metadata").handler(executionContext({ mediaId, description: "Human text" }));
  const before = structuredClone(await mediaRepo.findById({ workspaceId: WORKSPACE_ID, id: mediaId }));
  await assert.rejects(tool(deps, "media_update_metadata").handler(executionContext({ mediaId, expectedVersion, description: "Assistant text" })),
    error => error instanceof ToolInputError && /changed.*read.*inspect.*Nothing.*saved/i.test(error.message));
  assert.deepEqual(await mediaRepo.findById({ workspaceId: WORKSPACE_ID, id: mediaId }), before);
});

test.each([null, "1", false, {}, 0, 1.5, Number.MAX_SAFE_INTEGER + 1])("metadata tools reject invalid expectedVersion %j instead of dropping the guard", async expectedVersion => {
  const { deps, mediaRepo } = fakeDeps();
  const mediaId = await seedAsset(deps);
  const before = structuredClone(await mediaRepo.findById({ workspaceId: WORKSPACE_ID, id: mediaId }));
  await assert.rejects(tool(deps, "media_update_metadata").handler(executionContext({ mediaId, expectedVersion, description: "Unreviewed" })),
    error => error instanceof ToolInputError && /expectedVersion must be a positive safe integer/.test(error.message));
  assert.deepEqual(await mediaRepo.findById({ workspaceId: WORKSPACE_ID, id: mediaId }), before);
});

test("a read-only principal cannot use an observed version to update descriptions", async () => {
  const { deps, mediaRepo } = fakeDeps();
  const mediaId = await seedAsset(deps);
  const before = structuredClone(await mediaRepo.findById({ workspaceId: WORKSPACE_ID, id: mediaId }));
  const readOnly: MediaToolDeps = { ...deps, authorize: async () => ({ allowed: false, reason: "read-only" }) };
  await assert.rejects(tool(readOnly, "media_update_metadata").handler(executionContext({ mediaId, expectedVersion: 1, description: "Unreviewed" })), /not authorized/);
  assert.deepEqual(await mediaRepo.findById({ workspaceId: WORKSPACE_ID, id: mediaId }), before);
});

test("a matching version reaches the tool writer and returns its next version", async () => {
  const { deps, mediaRepo } = fakeDeps();
  const mediaId = await seedAsset(deps);
  const result = await tool(deps, "media_update_metadata").handler(executionContext({ mediaId, expectedVersion: 1, description: "  A rose garden.  " })) as {
    media: { version: number; description: string; createdBy: string; source: unknown };
  };
  assert.deepEqual({ version: result.media.version, description: result.media.description, createdBy: result.media.createdBy, source: result.media.source },
    { version: 2, description: "A rose garden.", createdBy: PRINCIPAL_ID, source: { kind: "upload" } });
  assert.equal((await mediaRepo.findById({ workspaceId: WORKSPACE_ID, id: mediaId }))?.version, 2);
});

test("legacy missing descriptions and provenance stay absent after listing and updating", async () => {
  const { deps, mediaRepo } = fakeDeps();
  const id = await seedAsset(deps);
  const seeded = await mediaRepo.findById({ workspaceId: WORKSPACE_ID, id });
  assert.ok(seeded);
  const legacy = new InMemoryMediaRepo({}, { initialRows: [{ ...seeded, source: { sha256: seeded.source.sha256 }, description: undefined }] });
  const legacyDeps = { ...deps, mediaRepo: legacy };
  const listed = await tool(legacyDeps, "media_list_assets").handler(executionContext({})) as { media: Array<Record<string, unknown>> };
  const updated = await tool(legacyDeps, "media_update_metadata").handler(executionContext({ mediaId: id, expectedVersion: 1, caption: "Caption only" })) as { media: Record<string, unknown> };
  for (const view of [listed.media[0]!, updated.media]) {
    assert.equal(Object.hasOwn(view, "description"), false);
    assert.equal(Object.hasOwn(view, "source"), false);
    assert.deepEqual(JSON.parse(JSON.stringify(view)), view);
  }
});

test("the registered commands each produce a validated discovery example", () => {
  expectCommandConformance(buildMediaRegistrations(fakeDeps().deps));
});
