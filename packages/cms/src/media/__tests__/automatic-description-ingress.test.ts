import { expect, test } from "vitest";
import type { MediaRecord } from "../types.js";
import { uploadMedia } from "../media-service.js";
import { mediaUploadRoute } from "../../admin-http/routes/media/upload.js";
import { mediaImportUrlRoute } from "../../admin-http/routes/media/import-url.js";
import { toStoredMediaResponse } from "../../admin-http/routes/media/stored-media-response.js";
import { descriptionPathFixture, IMAGE_BYTES } from "./automatic-description-paths.fixture.js";

type Ingress = "upload" | "url-import";
type Fixture = ReturnType<typeof descriptionPathFixture>;

async function runIngress({ path, f, signal }: { path: Ingress; f: Fixture; signal: AbortSignal }, _optional = {}) {
  const { deps } = f;
  const storeUpload = (input: Parameters<typeof uploadMedia>[0]["input"], optional: { signal?: AbortSignal } = {}) => uploadMedia({
    deps: { ...deps, blobRepo: deps.assetBlobRepo, renditionRepo: deps.assetRenditionRepo }, input,
  }, optional);
  const describe = ({ media, contentType, byteLength }: { media: MediaRecord; contentType: string; byteLength: number }) => toStoredMediaResponse({
    media, contentType, byteLength, resolvePublicUrls: async () => new Map(), resolveByteSizes: async () => new Map(),
  });
  const context = { id: "owner" };
  const authorize = async () => {};
  const outwardErrorMessage = () => "Image upload was refused";
  if (path === "upload") {
    const parsed = mediaUploadRoute.parse({ query: {}, params: {}, body: {
      filename: "square.png", contentType: "image/png", dataBase64: Buffer.from(IMAGE_BYTES).toString("base64"), caption: "Human caption", credit: "Human credit",
    } });
    if (!parsed.ok) throw new Error("Valid image upload did not parse");
    return mediaUploadRoute.handle({ input: parsed.value, context, authorize, deps: {
      workspaceId: deps.workspaceId, maxJsonUploadBytes: 1024, storeUpload: input => storeUpload({ ...input, workspaceId: deps.workspaceId }, { signal }),
      recordContentType: async () => {}, onUploaded: () => {}, describeStored: describe, outwardErrorMessage,
    } }, { signal });
  }
  return mediaImportUrlRoute.handle({ input: { body: { url: "https://images.example/square.png", caption: "Human caption", credit: "Human credit" } }, context, authorize, deps: {
    workspaceId: deps.workspaceId, fetchImage: async () => ({ bytes: IMAGE_BYTES, contentType: "image/png", url: new URL("https://images.example/square.png") }),
    uploadMedia: input => storeUpload(input, { signal }), mediaContentTypeStore: deps.mediaContentTypeStore,
    egressRefusalMessage: () => undefined, outwardErrorMessage,
    toMediaResponse: async ({ byteSize, ...input }) => (await describe({ ...input, byteLength: byteSize })).media,
  } }, { signal });
}

// Real upload, CAS repositories and admin projection; only vision and host I/O are injected.
test.each(["upload", "url-import"] as const)("admin %s preserves the saved capture outcome beside projected media", async path => {
  const f = descriptionPathFixture();
  const signal = new AbortController().signal;
  const result = await runIngress({ path, f, signal });
  expect(result).toMatchObject({ ok: true, value: { descriptionCapture: { status: "saved" }, media: {
    description: "A white square.", caption: "Human caption", credit: "Human credit", createdBy: "owner", version: 2,
  } } });
  expect(f.describe.mock.calls).toStrictEqual([[{ bytes: IMAGE_BYTES, contentType: "image/png" }, { signal }]]);
  const rows = await f.deps.mediaRepo.list({ workspaceId: "site" });
  expect(rows).toHaveLength(1);
  expect(rows[0]?.description).toBe("A white square.");
});

test.each(["upload", "url-import"] as const)("admin %s reports a failed capture without failing the stored upload or exposing diagnostics", async path => {
  const f = descriptionPathFixture();
  f.describe.mockRejectedValue(new Error("private provider key and request details"));
  const result = await runIngress({ path, f, signal: new AbortController().signal });
  expect(result).toMatchObject({ ok: true, value: { descriptionCapture: { status: "failed", reason: "description-unavailable" }, media: { createdBy: "owner", version: 1 } } });
  expect(JSON.stringify(result)).not.toContain("private provider");
  const rows = await f.deps.mediaRepo.list({ workspaceId: "site" });
  expect(rows).toHaveLength(1);
  expect(Object.hasOwn(rows[0]!, "description")).toBe(false);
});

test.each(["upload", "url-import"] as const)("admin %s reports denied description processing independently of upload authorization", async path => {
  const f = descriptionPathFixture();
  f.deps.imageDescription.authorize = async () => ({ allowed: false, reason: "denied" });
  const result = await runIngress({ path, f, signal: new AbortController().signal });
  expect(result).toMatchObject({ ok: true, value: { descriptionCapture: { status: "failed", reason: "permission-denied" }, media: { version: 1 } } });
  expect(f.describe.mock.calls).toEqual([]);
  expect(await f.deps.mediaRepo.list({ workspaceId: "site" })).toHaveLength(1);
});

test.each(["upload", "url-import"] as const)("admin %s omits capture outcomes when the host has no adapter", async path => {
  const f = descriptionPathFixture();
  Reflect.deleteProperty(f.deps, "imageDescription");
  const result = await runIngress({ path, f, signal: new AbortController().signal });
  if (!result.ok) throw new Error("Stored image upload did not succeed");
  expect(Object.keys(result.value)).toEqual(["media"]);
  expect(result.value.media).toMatchObject({ createdBy: "owner", version: 1 });
  expect(Object.hasOwn(result.value.media, "description")).toBe(false);
  expect(f.describe.mock.calls).toEqual([]);
});
