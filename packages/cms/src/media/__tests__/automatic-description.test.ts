import { createHash } from "node:crypto";
import { expect, test, vi } from "vitest";
import { uploadMedia, updateMediaMetadata, MEDIA_MAX_DESCRIPTION_LENGTH, type UploadMediaDeps } from "../media-service.js";
import { InMemoryMediaRepo, InMemoryAssetBlobRepo, InMemoryAssetRenditionRepo } from "../repo.memory.js";
import { InMemoryBlobStore } from "../blob-store.memory.js";
import type { MediaRecord } from "../types.js";
import type { AutomaticImageDescriptionPort } from "../automatic-description.js";
import { captureUploadedImageDescription } from "../automatic-description.js";

const PNG = new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64"));

function fixture() {
  let id = 0;
  const describe = vi.fn<AutomaticImageDescriptionPort["describe"]>(async () => ({ description: " A white square. " }));
  const authorize = vi.fn<AutomaticImageDescriptionPort["authorize"]>(async () => ({ allowed: true, reason: "grant" }));
  const deps = {
    createHash, clock: { nowMs: () => 0 }, idGen: { newId: () => `id-${++id}` },
    mediaRepo: new InMemoryMediaRepo({}), blobRepo: new InMemoryAssetBlobRepo({}),
    renditionRepo: new InMemoryAssetRenditionRepo({}), blobStore: new InMemoryBlobStore(),
    imageDescription: { describe, authorize },
  } satisfies UploadMediaDeps;
  const input = { workspaceId: "site", createdByPrincipal: "owner", bytes: PNG, contentType: "image/png", filename: "not-a-description.png",
    alt: "Accessibility", caption: "Caption", credit: "Credit", provenance: { kind: "generated" as const, provider: "artist", model: "brush" } };
  return { deps, input, describe, authorize };
}

async function onlyMedia({ deps }: Pick<ReturnType<typeof fixture>, "deps">): Promise<MediaRecord> {
  const rows = await deps.mediaRepo.list({ workspaceId: "site" });
  expect(rows).toHaveLength(1);
  return rows[0]!;
}

test("configured uploads describe stored image bytes with scoped permissions and a versioned write", async () => {
  const f = fixture();
  const save = vi.spyOn(f.deps.mediaRepo, "saveIfVersion");
  const result = await uploadMedia(f);
  expect(result.descriptionCapture).toStrictEqual({ status: "saved" });
  expect(f.describe.mock.calls).toStrictEqual([[{ bytes: PNG, contentType: "image/png" }, {}]]);
  const scope = { workspaceId: "site", principalId: "owner", entityType: "media", entityId: result.media.id };
  expect(f.authorize.mock.calls).toStrictEqual([
    [{ ...scope, permission: "media.read" }], [{ ...scope, permission: "media.update" }], [{ ...scope, permission: "media.update" }],
  ]);
  expect(save.mock.calls).toStrictEqual([[{ record: result.media, ifVersion: 1 }]]);
  expect(result.media).toMatchObject({ description: "A white square.", createdBy: "owner", version: 2, alt: "Accessibility", caption: "Caption", credit: "Credit",
    source: { provenance: f.input.provenance, sha256: createHash("sha256").update(PNG).digest("hex") } });
  expect(await onlyMedia(f)).toStrictEqual(result.media);
  expect(await f.deps.renditionRepo.listByAsset({ workspaceId: "site", assetId: result.media.id })).toHaveLength(1);
});

test.each(["Human description", "", "   "])("automatic capture preserves an explicit description %j", async description => {
  const f = fixture();
  const result = await uploadMedia({ ...f, input: { ...f.input, description } });
  expect(result.descriptionCapture).toStrictEqual({ status: "skipped", reason: "description-present" });
  expect(result.media.description).toBe(description.trim());
  expect(result.media.version).toBe(1);
  expect(f.describe.mock.calls).toEqual([]);
  expect(f.authorize.mock.calls).toEqual([]);
  expect(await onlyMedia(f)).toStrictEqual(result.media);
});

test("an omitted capture port retains the original upload result", async () => {
  const f = fixture();
  const { imageDescription: _removed, ...deps } = f.deps;
  const result = await uploadMedia({ deps, input: f.input });
  expect(Object.keys(result)).toStrictEqual(["media"]);
  expect(Object.hasOwn(result.media, "description")).toBe(false);
  expect(result.media.version).toBe(1);
});

test("capture uses sanitized stored SVG bytes rather than the caller's original markup", async () => {
  const f = fixture();
  const bytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(1)</script><rect width="1" height="1"/></svg>');
  const result = await uploadMedia({ ...f, input: { ...f.input, bytes, contentType: "image/svg+xml", filename: "square.svg" } });
  const blob = await f.deps.blobRepo.findByHash({ workspaceId: "site", sha256: result.media.source.sha256 });
  expect(blob).not.toBeNull();
  const stored = await f.deps.blobStore.get({ storageKey: blob!.storageKey });
  expect(f.describe.mock.calls).toStrictEqual([[{ bytes: stored, contentType: "image/svg+xml" }, {}]]);
  expect(new TextDecoder().decode(stored)).not.toMatch(/script|onload|alert/);
  expect(stored).not.toEqual(bytes);
  expect(result.descriptionCapture).toStrictEqual({ status: "saved" });
});

test("declared image MIME cannot make non-image bytes visual evidence", async () => {
  const f = fixture();
  const result = await uploadMedia({ ...f, input: { ...f.input, bytes: new TextEncoder().encode("not an image") } });
  expect(result.descriptionCapture).toStrictEqual({ status: "skipped", reason: "not-image" });
  expect(f.describe.mock.calls).toEqual([]);
  expect(Object.hasOwn(result.media, "description")).toBe(false);
  expect(await onlyMedia(f)).toStrictEqual(result.media);
});

test("private images stay local without an outbound description request", async () => {
  const f = fixture();
  const result = await uploadMedia({ ...f, input: { ...f.input, access: "private" } });
  expect(result.descriptionCapture).toStrictEqual({ status: "skipped", reason: "private-image" });
  expect(f.describe.mock.calls).toEqual([]);
  expect(f.authorize.mock.calls).toEqual([]);
  expect(await onlyMedia(f)).toStrictEqual(result.media);
});

test.each(["media.read", "media.update"])("denied %s prevents image disclosure and description writes", async permission => {
  const f = fixture();
  f.authorize.mockImplementation(async input => ({ allowed: input.permission !== permission, reason: "private policy detail" }));
  const read = vi.spyOn(f.deps.blobStore, "get");
  const result = await uploadMedia(f);
  expect(result.descriptionCapture).toStrictEqual({ status: "failed", reason: "permission-denied" });
  expect(read.mock.calls).toEqual([]);
  expect(f.describe.mock.calls).toEqual([]);
  expect(result.media.version).toBe(1);
  expect(await onlyMedia(f)).toStrictEqual(result.media);
  expect(JSON.stringify(result)).not.toContain("private policy detail");
});

test("authorization outages are explicit and never expose diagnostics", async () => {
  const f = fixture();
  f.authorize.mockRejectedValue(new Error("secret authorization service URL"));
  const result = await uploadMedia(f);
  expect(result.descriptionCapture).toStrictEqual({ status: "failed", reason: "authorization-unavailable" });
  expect(f.describe.mock.calls).toEqual([]);
  expect(JSON.stringify(result)).not.toContain("secret");
  expect(await onlyMedia(f)).toStrictEqual(result.media);
});

test("a provider outage preserves the completed upload with a safe failure outcome", async () => {
  const f = fixture();
  f.describe.mockRejectedValue(new Error("token=secret; https://private-provider"));
  const result = await uploadMedia(f);
  expect(result.descriptionCapture).toStrictEqual({ status: "failed", reason: "description-unavailable" });
  expect(result.media.version).toBe(1);
  expect(Object.hasOwn(result.media, "description")).toBe(false);
  expect(await onlyMedia(f)).toStrictEqual(result.media);
  expect(JSON.stringify(result)).not.toMatch(/secret|private-provider/);
});

test.each(["", " \n ", "x".repeat(MEDIA_MAX_DESCRIPTION_LENGTH + 1)])("invalid provider text (%j) never becomes stored metadata", async description => {
  const f = fixture();
  f.describe.mockResolvedValue({ description });
  const result = await uploadMedia(f);
  expect(result.descriptionCapture).toStrictEqual({ status: "failed", reason: "invalid-description" });
  expect(result.media.version).toBe(1);
  expect(Object.hasOwn(result.media, "description")).toBe(false);
  expect(await onlyMedia(f)).toStrictEqual(result.media);
});

test.each(["Human edit", ""])("a human description %j written during capture survives without a retry", async description => {
  const f = fixture();
  let current: MediaRecord | undefined;
  f.describe.mockImplementation(async () => {
    const media = await onlyMedia(f);
    current = (await updateMediaMetadata({ deps: f.deps, input: { workspaceId: "site", id: media.id, description } })).media;
    return { description: "Automatic text" };
  });
  const save = vi.spyOn(f.deps.mediaRepo, "saveIfVersion");
  const result = await uploadMedia(f);
  expect(result.descriptionCapture).toStrictEqual({ status: "failed", reason: "version-conflict" });
  expect(await onlyMedia(f)).toStrictEqual(current);
  expect(save.mock.calls.map(([input]) => input.ifVersion)).toStrictEqual([1, 1]);
  expect(f.describe.mock.calls).toHaveLength(1);
});

test.each(["replace", "trash", "delete"])("a concurrent %s refuses the automatic write without resurrecting old state", async change => {
  const f = fixture();
  let current: MediaRecord | null = null;
  f.describe.mockImplementation(async () => {
    const media = await onlyMedia(f);
    if (change === "delete") await f.deps.mediaRepo.remove({ workspaceId: "site", id: media.id });
    else {
      current = { ...media, version: media.version + 1, ...(change === "trash" ? { status: "trashed" as const } : { source: { sha256: "replacement-bytes", provenance: { kind: "upload" as const } } }) };
      await f.deps.mediaRepo.save(current);
    }
    return { description: "Old image text" };
  });
  const result = await uploadMedia(f);
  expect(result.descriptionCapture).toStrictEqual({ status: "failed", reason: "version-conflict" });
  expect(await f.deps.mediaRepo.findById({ workspaceId: "site", id: result.media.id })).toStrictEqual(current);
});

test("revoked update permission after inspection leaves metadata untouched", async () => {
  const f = fixture();
  f.describe.mockImplementation(async () => {
    f.authorize.mockResolvedValue({ allowed: false, reason: "revoked" });
    return { description: "Must not save" };
  });
  const result = await uploadMedia(f);
  expect(result.descriptionCapture).toStrictEqual({ status: "failed", reason: "permission-denied" });
  expect(result.media.version).toBe(1);
  expect(await onlyMedia(f)).toStrictEqual(result.media);
});

test("cancellation reaches the describer and cannot save late text", async () => {
  const f = fixture();
  const controller = new AbortController();
  f.describe.mockImplementation(async () => { controller.abort(); return { description: "Late text" }; });
  const result = await uploadMedia(f, { signal: controller.signal });
  expect(f.describe.mock.calls[0]?.[1]).toStrictEqual({ signal: controller.signal });
  expect(result.descriptionCapture).toStrictEqual({ status: "failed", reason: "cancelled" });
  expect(result.media.version).toBe(1);
  expect(await onlyMedia(f)).toStrictEqual(result.media);
});

test("corrupted stored bytes cannot supply visual evidence", async () => {
  const f = fixture();
  vi.spyOn(f.deps.blobStore, "get").mockResolvedValue(new Uint8Array([...PNG, 1]));
  const result = await uploadMedia(f);
  expect(result.descriptionCapture).toStrictEqual({ status: "failed", reason: "image-bytes-unavailable" });
  expect(f.describe.mock.calls).toEqual([]);
  expect(await onlyMedia(f)).toStrictEqual(result.media);
});

test("a repository without conditional writes cannot enable automatic metadata writes", async () => {
  const f = fixture();
  const repo = f.deps.mediaRepo;
  const mediaRepo = { findById: repo.findById.bind(repo), findBySlug: repo.findBySlug.bind(repo), list: repo.list.bind(repo), save: repo.save.bind(repo), remove: repo.remove.bind(repo) };
  const result = await uploadMedia({ ...f, deps: { ...f.deps, mediaRepo } });
  expect(result.descriptionCapture).toStrictEqual({ status: "failed", reason: "conditional-write-unavailable" });
  expect(f.describe.mock.calls).toEqual([]);
  expect(result.media.version).toBe(1);
  expect(await onlyMedia(f)).toStrictEqual(result.media);
});

test.each([null, {}, { description: 23 }, { description: null }, "a caption"])("malformed provider output %j cannot create metadata", async result => {
  const f = fixture();
  // The external adapter can violate its TypeScript contract at runtime.
  f.describe.mockResolvedValue(result as unknown as { description: string });
  const saved = await uploadMedia(f);
  expect(saved.descriptionCapture).toStrictEqual({ status: "failed", reason: "invalid-description" });
  expect(saved.media.version).toBe(1);
  expect(Object.hasOwn(saved.media, "description")).toBe(false);
  expect(await onlyMedia(f)).toStrictEqual(saved.media);
});

test("a provider description at the shared maximum is saved without truncation", async () => {
  const f = fixture();
  const description = "x".repeat(MEDIA_MAX_DESCRIPTION_LENGTH);
  f.describe.mockResolvedValue({ description });
  const result = await uploadMedia(f);
  expect(result.descriptionCapture).toStrictEqual({ status: "saved" });
  expect(result.media.description).toBe(description);
  expect(await onlyMedia(f)).toStrictEqual(result.media);
});

test("a mutating vision adapter cannot change stored source bytes", async () => {
  const f = fixture();
  f.describe.mockImplementation(async ({ bytes }) => { bytes.fill(0); return { description: "A white square." }; });
  const result = await uploadMedia(f);
  const blob = await f.deps.blobRepo.findByHash({ workspaceId: "site", sha256: result.media.source.sha256 });
  expect(blob).not.toBeNull();
  expect(await f.deps.blobStore.get({ storageKey: blob!.storageKey })).toStrictEqual(PNG);
  expect(result.descriptionCapture).toStrictEqual({ status: "saved" });
});

test("a conditional storage failure is reported without retrying or losing the image", async () => {
  const f = fixture();
  const save = vi.spyOn(f.deps.mediaRepo, "saveIfVersion").mockRejectedValue(new Error("private database path"));
  const result = await uploadMedia(f);
  expect(result.descriptionCapture).toStrictEqual({ status: "failed", reason: "metadata-write-unavailable" });
  expect(save.mock.calls).toHaveLength(1);
  expect(result.media.version).toBe(1);
  expect(await onlyMedia(f)).toStrictEqual(result.media);
  expect(JSON.stringify(result)).not.toContain("private database path");
});

test("a cancelled request never sends stored bytes to the describer", async () => {
  const f = fixture();
  const controller = new AbortController();
  controller.abort();
  const result = await uploadMedia(f, { signal: controller.signal });
  expect(result.descriptionCapture).toStrictEqual({ status: "failed", reason: "cancelled" });
  expect(f.describe.mock.calls).toEqual([]);
  expect(await onlyMedia(f)).toStrictEqual(result.media);
});

test("a version change before byte inspection prevents any vision request", async () => {
  const f = fixture();
  let current: MediaRecord | undefined;
  f.authorize.mockImplementation(async request => {
    if (request.permission === "media.update") {
      const media = await onlyMedia(f);
      current = (await updateMediaMetadata({ deps: f.deps, input: { workspaceId: "site", id: media.id, caption: "New human caption" } })).media;
    }
    return { allowed: true, reason: "grant" };
  });
  const read = vi.spyOn(f.deps.blobStore, "get");
  const result = await uploadMedia(f);
  expect(result.descriptionCapture).toStrictEqual({ status: "failed", reason: "version-conflict" });
  expect(f.describe.mock.calls).toEqual([]);
  expect(read.mock.calls).toEqual([]);
  expect(await onlyMedia(f)).toStrictEqual(current);
});

test("a missing original blob reports incomplete capture while preserving the library row", async () => {
  const f = fixture();
  vi.spyOn(f.deps.blobRepo, "findByHash").mockResolvedValue(null);
  const result = await uploadMedia(f);
  expect(result.descriptionCapture).toStrictEqual({ status: "failed", reason: "image-bytes-unavailable" });
  expect(f.describe.mock.calls).toEqual([]);
  expect(Object.hasOwn(result.media, "description")).toBe(false);
  expect(await onlyMedia(f)).toStrictEqual(result.media);
});

test("deduplicated image bytes retain separate creator identity and editorial metadata during capture", async () => {
  const f = fixture();
  const first = await uploadMedia(f);
  const second = await uploadMedia({ ...f, input: { ...f.input, createdByPrincipal: "second-owner", caption: "Second caption", provenance: { kind: "upload" } } });
  expect(second.media.source.sha256).toBe(first.media.source.sha256);
  expect(second.media.id).not.toBe(first.media.id);
  expect(first.media).toMatchObject({ createdBy: "owner", caption: "Caption", description: "A white square.", source: { provenance: f.input.provenance } });
  expect(second.media).toMatchObject({ createdBy: "second-owner", caption: "Second caption", description: "A white square.", source: { provenance: { kind: "upload" } } });
  expect(await f.deps.mediaRepo.list({ workspaceId: "site" })).toStrictEqual([first.media, second.media]);
  expect(await f.deps.blobRepo.list({ workspaceId: "site" })).toHaveLength(1);
  expect(f.describe.mock.calls).toHaveLength(2);
});

test.each([
  { change: "inactive", patch: { status: "trashed" as const }, reason: "inactive" },
  { change: "document", patch: { kind: "document" as const }, reason: "not-image" },
  { change: "known audio", patch: { source: { contentType: "audio/mpeg" } }, reason: "not-image" },
])("capture skips $change media before requesting permissions or bytes", async ({ patch, reason }) => {
  const f = fixture();
  const { imageDescription: _port, ...uploadDeps } = f.deps;
  const uploaded = await uploadMedia({ deps: uploadDeps, input: f.input });
  const media = { ...uploaded.media, ...patch, source: { ...uploaded.media.source, ...("source" in patch ? patch.source : {}) } };
  // Seed the observed row: normal updates intentionally preserve its original kind.
  f.deps.mediaRepo = new InMemoryMediaRepo({}, { initialRows: [media] });
  expect(await onlyMedia(f)).toStrictEqual(media);
  expect(await captureUploadedImageDescription({ deps: f.deps, media, principalId: "owner" })).toStrictEqual({
    media, descriptionCapture: { status: "skipped", reason },
  });
  expect(f.authorize.mock.calls).toEqual([]);
  expect(f.describe.mock.calls).toEqual([]);
  expect(await onlyMedia(f)).toStrictEqual(media);
});

test.each(["missing", "hash", "description", "private"] as const)(
  "a %s change before inspection refuses stale image capture even without a version increment", async change => {
    const f = fixture();
    const { imageDescription: _port, ...uploadDeps } = f.deps;
    const { media } = await uploadMedia({ deps: uploadDeps, input: f.input });
    const current = { ...media, ...(change === "description" ? { description: "Human text" } : {}),
      source: { ...media.source, ...(change === "hash" ? { sha256: "replacement-hash" } : {}), ...(change === "private" ? { private: true as const } : {}) } };
    if (change === "missing") await f.deps.mediaRepo.remove({ workspaceId: "site", id: media.id });
    else await f.deps.mediaRepo.save(current);
    expect(await captureUploadedImageDescription({ deps: f.deps, media, principalId: "owner" })).toStrictEqual({
      media, descriptionCapture: { status: "failed", reason: "version-conflict" },
    });
    expect(f.describe.mock.calls).toEqual([]);
    expect(await f.deps.mediaRepo.findById({ workspaceId: "site", id: media.id })).toStrictEqual(change === "missing" ? null : current);
  },
);

test.each([0, 1.5, Number.MAX_SAFE_INTEGER + 1])("capture refuses invalid observed version %j without a provider call", async version => {
  const f = fixture();
  const { imageDescription: _port, ...uploadDeps } = f.deps;
  const uploaded = await uploadMedia({ deps: uploadDeps, input: f.input });
  const media = { ...uploaded.media, version };
  // Match the stored version so the stale-row guard cannot hide a missing numeric-version check.
  await f.deps.mediaRepo.save(media);
  expect(await captureUploadedImageDescription({ deps: f.deps, media, principalId: "owner" })).toStrictEqual({
    media, descriptionCapture: { status: "failed", reason: "version-conflict" },
  });
  expect(f.describe.mock.calls).toEqual([]);
  expect(await onlyMedia(f)).toStrictEqual(media);
});

test("legacy images without a recorded MIME type are sniffed and described with the caller's live signal", async () => {
  const f = fixture();
  const { imageDescription: _port, ...uploadDeps } = f.deps;
  const uploaded = await uploadMedia({ deps: uploadDeps, input: f.input });
  const { contentType: _type, ...source } = uploaded.media.source;
  const media = { ...uploaded.media, source };
  await f.deps.mediaRepo.save(media);
  const controller = new AbortController();
  const result = await captureUploadedImageDescription({ deps: f.deps, media, principalId: "owner" }, { signal: controller.signal });
  expect(result).toStrictEqual({ media: { ...media, description: "A white square.", version: 2, updatedAt: "1970-01-01T00:00:00.000Z" },
    descriptionCapture: { status: "saved" } });
  expect(f.describe.mock.calls).toEqual([[{ bytes: PNG, contentType: "image/png" }, { signal: controller.signal }]]);
  expect(await onlyMedia(f)).toStrictEqual(result.media);
});
