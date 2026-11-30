import { expect, test } from "vitest";
import type { AssetTheme } from "@jini-ai/core/contracts/site/asset-transfer-tool-ports";
import { prepareAssetWrites, writeAssetFiles, type AssetDestinationDeps } from "../asset-destinations.js";
import { descriptionPathFixture, importBinding, IMAGE_BYTES } from "../../media/__tests__/automatic-description-paths.fixture.js";

function unexpectedAssetCall(): never { throw new Error("Media transfer called an unrelated destination"); }

function fixture() {
  const f = descriptionPathFixture();
  const binding = importBinding();
  const deps: AssetDestinationDeps<AssetTheme> = {
    workspaceId: "site", authorize: async () => ({ allowed: true, reason: "granted" }),
    permissions: { site: "files.manage", picked: "files.manage", theme: "theme.edit", media: "media.upload", library: "media.upload" },
    refuseUnexpectedKeys: () => {},
    fs: { siteFolder: unexpectedAssetCall, inspect: unexpectedAssetCall, prepareSite: unexpectedAssetCall, preparePicked: unexpectedAssetCall,
      writePrepared: unexpectedAssetCall, chooseNextName: unexpectedAssetCall },
    theme: { findTheme: unexpectedAssetCall, checkThemeWrite: unexpectedAssetCall, writeThemeFile: unexpectedAssetCall, reloadTheme: unexpectedAssetCall },
    library: { saveDocument: unexpectedAssetCall },
    media: { validateBytes: () => "image/png", persist: (input, optional) => binding.persistImportedMedia({
      ...input, routeDeps: f.deps, resolvePublicUrls: f.resolvePublicUrls,
    }, optional) },
  };
  const prepared = prepareAssetWrites({ deps, destination: { kind: "media" }, files: [
    { path: "first.png", bytes: Buffer.from(IMAGE_BYTES) }, { path: "second.png", bytes: Buffer.from(IMAGE_BYTES) },
  ] });
  return { ...f, destination: deps, prepared, binding };
}

test("media batch receipts retain each capture outcome even when files share the same blob", async () => {
  const f = fixture();
  f.describe.mockResolvedValueOnce({ description: "Observed white square" }).mockRejectedValueOnce(new Error("private vision details"));
  const ctx = f.context({});
  const result = await writeAssetFiles({ deps: f.destination, ctx, prepared: f.prepared });
  expect(result).toMatchObject({ written: ["first.png", "second.png"], skipped: [], media: [
    { title: "first", createdBy: "owner", version: 2, description: "Observed white square", descriptionCapture: { status: "saved" } },
    { title: "second", createdBy: "owner", version: 1, descriptionCapture: { status: "failed", reason: "description-unavailable" } },
  ] });
  expect(JSON.stringify(result)).not.toContain("private vision details");
  const rows = await f.deps.mediaRepo.list({ workspaceId: "site" });
  expect(rows).toHaveLength(2);
  expect(new Set(rows.map(row => row.id)).size).toBe(2);
  expect(new Set(rows.map(row => row.source.sha256)).size).toBe(1);
  expect(rows.find(row => row.title === "first")?.description).toBe("Observed white square");
  expect(Object.hasOwn(rows.find(row => row.title === "second")!, "description")).toBe(false);
  expect(f.describe.mock.calls).toStrictEqual([
    [{ bytes: IMAGE_BYTES, contentType: "image/png" }, { signal: ctx.signal }],
    [{ bytes: IMAGE_BYTES, contentType: "image/png" }, { signal: ctx.signal }],
  ]);
});

test("asset persistence forwards cancellation through the bound importer and prevents a late description write", async () => {
  const f = fixture();
  const controller = new AbortController();
  f.describe.mockImplementation(async () => { controller.abort(); return { description: "Late automatic text" }; });
  const result = await writeAssetFiles({ deps: f.destination, ctx: { ...f.context({}), signal: controller.signal }, prepared: { ...f.prepared, files: f.prepared.files.slice(0, 1) } });
  expect(result).toMatchObject({ written: ["first.png"], skipped: [], media: [
    { version: 1, descriptionCapture: { status: "failed", reason: "cancelled" } },
  ] });
  expect(f.describe.mock.calls).toStrictEqual([[{ bytes: IMAGE_BYTES, contentType: "image/png" }, { signal: controller.signal }]]);
  const rows = await f.deps.mediaRepo.list({ workspaceId: "site" });
  expect(rows).toHaveLength(1);
  expect(rows[0]?.version).toBe(1);
  expect(Object.hasOwn(rows[0]!, "description")).toBe(false);
});

test("a vision adapter cannot mutate stored Buffer-backed image bytes during asset ingestion", async () => {
  const f = fixture();
  f.describe.mockImplementation(async ({ bytes }) => {
    bytes.fill(0);
    return { description: "Observed before the adapter reused its input buffer" };
  });
  const result = await writeAssetFiles({ deps: f.destination, ctx: f.context({}), prepared: { ...f.prepared, files: f.prepared.files.slice(0, 1) } });
  expect(result).toMatchObject({ media: [{ descriptionCapture: { status: "saved" }, version: 2 }] });
  const [media] = await f.deps.mediaRepo.list({ workspaceId: "site" });
  const blob = await f.deps.assetBlobRepo.findByHash({ workspaceId: "site", sha256: media!.source.sha256 });
  const stored = await f.deps.blobStore.get({ storageKey: blob!.storageKey });
  expect(new Uint8Array(stored)).toStrictEqual(IMAGE_BYTES);
  expect(f.deps.createHash("sha256").update(stored).digest("hex")).toBe(media!.source.sha256);
  expect(f.prepared.files[0]?.bytes).toEqual(Buffer.from(IMAGE_BYTES));
});

test.each(["Human description", ""])("bound plugin ingestion preserves explicit description %j and its skip outcome", async description => {
  const f = fixture();
  const result = await f.binding.persistImportedMedia({ routeDeps: f.deps, resolvePublicUrls: f.resolvePublicUrls,
    input: { workspaceId: "site", bytes: IMAGE_BYTES, filename: "square.png", contentType: "image/png", createdByPrincipal: "owner", description },
    actorId: "owner", sourceUrl: "",
  }, { signal: new AbortController().signal });
  expect(result).toMatchObject({ media: { description, version: 1 }, descriptionCapture: { status: "skipped", reason: "description-present" } });
  expect(f.describe.mock.calls).toEqual([]);
  const rows = await f.deps.mediaRepo.list({ workspaceId: "site" });
  expect(rows).toHaveLength(1);
  expect(rows[0]?.description).toBe(description);
});

test("media batch receipts retain their old shape when capture is not configured", async () => {
  const f = fixture();
  Reflect.deleteProperty(f.deps, "imageDescription");
  const result = await writeAssetFiles({ deps: f.destination, ctx: f.context({}), prepared: f.prepared });
  if (!("media" in result)) throw new Error("Media transfer did not return media receipts");
  expect(Object.keys(result)).toEqual(["written", "skipped", "media"]);
  expect(result.media).toHaveLength(2);
  for (const media of result.media) {
    expect(Object.hasOwn(media, "descriptionCapture")).toBe(false);
    expect(Object.hasOwn(media, "description")).toBe(false);
    expect(media.version).toBe(1);
  }
  expect(f.describe.mock.calls).toEqual([]);
});
