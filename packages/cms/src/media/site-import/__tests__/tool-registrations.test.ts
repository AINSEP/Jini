import { compileCommandValidator, expectCommandConformance } from "../../../__tests__/command-conformance.js";
import { describe, expect, it, vi } from "vitest";
import type { ImageCodecPort, MediaRecord } from "@jini-ai/core/contracts/site/cms-media";
import type { ToolExecutionContext } from "@jini-ai/core";
import { createHash } from "node:crypto";
import * as filesystem from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStagedFileAdapter } from "@jini-ai/platform/fs";
import { buildMediaImportAgentToolCatalog } from "../agent-tools.js";
import { buildMediaImportRegistrations, contributeMediaImportTools, type MediaImportToolDeps } from "../tool-registrations.js";

const bytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const media: MediaRecord = {
  id: "asset", workspaceId: "workspace", slug: "picture", title: "Picture", alt: "", caption: "", credit: "",
  source: { sha256: "hash" }, status: "active", version: 1, createdAt: "2026-11-25T00:00:00Z",
  updatedAt: "2026-11-25T00:00:00Z", width: null, height: null, cssClass: null, htmlAttributes: null,
};
const catalog = buildMediaImportAgentToolCatalog({ fsRootIds: ["site"], fsFolderReadRecovery: "Pick a folder.", mediaAssetReadToolId: "read_asset" });
function fixture() {
  const deps = {
    workspaceId: "workspace", authorize: vi.fn(async () => ({ allowed: true, reason: "granted" })),
    refuseUnexpectedKeys: vi.fn(),
    storage: {
      canUploadStagedVideo: vi.fn(async () => false),
      uploadStagedVideo: vi.fn<MediaImportToolDeps["storage"]["uploadStagedVideo"]>(async () => ({ media })),
      upload: vi.fn(async () => ({ media })), recordContentType: vi.fn(async () => {}),
      resolvePublicUrls: vi.fn(async () => new Map([[media.id, "https://public.example/picture"]])),
    },
    source: {
      ordinaryMaxBytes: 50_000_000,
      withLocalStream: vi.fn<MediaImportToolDeps["source"]["withLocalStream"]>() as ReturnType<typeof vi.fn<MediaImportToolDeps["source"]["withLocalStream"]>> & MediaImportToolDeps["source"]["withLocalStream"],
      withStagedFile: vi.fn<MediaImportToolDeps["source"]["withStagedFile"]>() as ReturnType<typeof vi.fn<MediaImportToolDeps["source"]["withStagedFile"]>> & MediaImportToolDeps["source"]["withStagedFile"],
      fetchRemote: vi.fn(async () => ({ bytes, contentType: "image/jpeg", url: new URL("https://cdn.example/final.png") })),
      resolveLocal: vi.fn(() => ({ rootPath: "/site", relativePath: "image.png" })),
      readLocal: vi.fn(async () => bytes), localReadLimit: vi.fn(() => 50_000_000), validateBytes: vi.fn(() => "image/png"),
    },
    refusals: {
      isEgressRefusal: vi.fn(() => false), describeEgressRefusal: vi.fn(() => undefined),
      logEgressRefusal: vi.fn(), isPathRefusal: vi.fn(() => false),
    },
    replacement: {
      findById: vi.fn(async () => media), isAvailable: vi.fn(() => true), replace: vi.fn(async () => media),
    },
  } satisfies MediaImportToolDeps;
  const controller = new AbortController();
  const ctx = (input: unknown): ToolExecutionContext => ({ input, executionId: "execution", principal: { id: "agent" }, run: { id: "run" }, signal: controller.signal });
  const registrations = buildMediaImportRegistrations({ deps, catalog });
  const handler = (id: string) => registrations.find(({ descriptor }) => descriptor.id === id)!.handler;
  return { deps, controller, ctx, handler };
}

describe("media import execution", () => {
  describe.each([
    { toolId: "media_import_from_url", input: { url: "https://request.example/image" }, sourceUrl: "https://cdn.example/final.png",
      provenance: { kind: "url" as const, url: "https://cdn.example/final.png" } },
    { toolId: "media_import_local_file", input: { root: "site", path: "image.png" }, sourceUrl: "",
      provenance: { kind: "upload" as const, path: "image.png" } },
  ])("$toolId metadata", ({ toolId, input, sourceUrl, provenance }) => {
    it.each([
      { state: "absent", description: undefined, expected: {} },
      { state: "cleared", description: "", expected: { description: "" } },
      { state: "written", description: "A path through a garden.", expected: { description: "A path through a garden." } },
    ])("returns the stored $state description and source without deriving creator identity", async ({ description, expected }) => {
      const { deps, ctx, handler } = fixture();
      const stored: MediaRecord = { ...media, description, createdBy: "authenticated-creator", credit: "Editorial credit",
        source: { sha256: "hash", provenance } };
      deps.storage.upload.mockResolvedValue({ media: stored });
      // Returning stored text rather than echoing input also protects normalized or retained descriptions.
      const result = await handler(toolId)(ctx({ ...input, description: "Requested text" }));
      expect(result).toStrictEqual({ media: {
        id: "asset", createdBy: "authenticated-creator", slug: "picture", title: "Picture", alt: "", caption: "",
        credit: "Editorial credit", sha256: "hash", status: "active", version: 1,
        publicUrl: "https://public.example/picture", sourceUrl, source: provenance, ...expected,
      } });
      expect(JSON.parse(JSON.stringify(result))).toStrictEqual(result);
      expect(stored.description).toBe(description);
    });
  });

  it("keeps an explicit description clear and the recorded source in the import-preview JSON", async () => {
    const { deps, ctx } = fixture();
    const provenance = { kind: "url" as const, url: "https://stored.example/original.png" };
    deps.storage.upload.mockResolvedValue({ media: { ...media, description: "", source: { sha256: "hash", provenance } } });
    const imageCodec: ImageCodecPort = {
      inspect: async () => { throw new Error("preview must only encode"); },
      encode: async () => ({ bytes: Uint8Array.from([7, 8, 9]), width: 64, height: 32 }),
      encodeTiles: async () => { throw new Error("preview must not tile"); },
    };
    const registration = buildMediaImportRegistrations({ deps: { ...deps, imageCodec }, catalog })
      .find(({ descriptor }) => descriptor.id === "media_import_from_url")!;
    const result = await registration.handler(ctx({ url: "https://request.example/image" })) as {
      content: [{ type: string; text: string }, { type: string; mimeType: string; data: string }];
    };
    expect(result.content[0].type).toBe("text");
    expect(JSON.parse(result.content[0].text)).toMatchObject({
      media: { description: "", source: provenance, sourceUrl: "https://cdn.example/final.png" },
    });
    expect(result.content[1]).toEqual({ type: "image", mimeType: "image/webp", data: "BwgJ", title: "Picture", href: "https://public.example/picture" });
  });

  it("permission denial touches neither source nor storage", async () => {
    const { deps, ctx, handler } = fixture();
    deps.authorize.mockResolvedValue({ allowed: false, reason: "denied" });
    await expect(handler("media_import_from_url")(ctx({ url: "https://request.example/image" }))).rejects.toThrow(/not authorized/);
    await expect(handler("media_import_local_file")(ctx({ root: "site", path: "image.png" }))).rejects.toThrow(/not authorized/);
    expect(deps.source.fetchRemote).not.toHaveBeenCalled();
    expect(deps.source.resolveLocal).not.toHaveBeenCalled();
    expect(deps.source.readLocal).not.toHaveBeenCalled();
    expect(deps.storage.upload).not.toHaveBeenCalled();
    expect(deps.storage.recordContentType).not.toHaveBeenCalled();
    expect(deps.storage.resolvePublicUrls).not.toHaveBeenCalled();
  });

  it("redirect-final source and sniffed type are recorded", async () => {
    const { deps, ctx, handler } = fixture();
    const result = await handler("media_import_from_url")(ctx({ url: "https://request.example/image" }));
    expect(deps.storage.upload).toHaveBeenCalledWith({ input: expect.objectContaining({ provenance: { kind: "url", url: "https://cdn.example/final.png" }, createdByPrincipal: "agent" }) }, { signal: ctx({}).signal });
    expect(deps.storage.recordContentType).toHaveBeenCalledWith({ workspaceId: "workspace", sha256: "hash", contentType: "image/png" }, {});
    expect(result).toMatchObject({ media: { sourceUrl: "https://cdn.example/final.png", publicUrl: "https://public.example/picture", createdBy: null } });
    expect(deps.storage.upload.mock.invocationCallOrder[0]).toBeLessThan(deps.storage.recordContentType.mock.invocationCallOrder[0]!);
    expect(deps.storage.recordContentType.mock.invocationCallOrder[0]).toBeLessThan(deps.storage.resolvePublicUrls.mock.invocationCallOrder[0]!);
  });

  it("replace capability refusal precedes source access", async () => {
    const { deps, ctx, handler } = fixture();
    deps.replacement.isAvailable.mockReturnValue(false);
    await expect(handler("media_replace_file")(ctx({ mediaId: "asset", url: "https://request.example/image" }))).rejects.toThrow(/unavailable on this storage adapter/);
    expect(deps.source.fetchRemote).not.toHaveBeenCalled();
    expect(deps.source.readLocal).not.toHaveBeenCalled();
    expect(deps.replacement.replace).not.toHaveBeenCalled();
  });

  it("abort after acquiring bytes leaves storage untouched", async () => {
    for (const toolId of ["media_import_from_url", "media_import_local_file", "media_replace_file"]) {
      const { deps, controller, ctx, handler } = fixture();
      deps.source.fetchRemote.mockImplementation(async () => {
        controller.abort();
        return { bytes, contentType: "image/jpeg", url: new URL("https://cdn.example/final.png") };
      });
      deps.source.readLocal.mockImplementation(async () => { controller.abort(); return bytes; });
      const input = toolId === "media_import_local_file" ? { root: "site", path: "image.png" } : { mediaId: "asset", url: "https://request.example/image" };
      await expect(handler(toolId)(ctx(input))).rejects.toThrow();
      expect(deps.storage.upload).not.toHaveBeenCalled();
      expect(deps.replacement.replace).not.toHaveBeenCalled();
      expect(deps.storage.recordContentType).not.toHaveBeenCalled();
      expect(deps.storage.resolvePublicUrls).not.toHaveBeenCalled();
    }
  });

  it("storage content-type refusal cannot become success", async () => {
    const { deps, ctx, handler } = fixture();
    const failure = new Error("content-type store refused");
    deps.storage.recordContentType.mockRejectedValue(failure);
    await expect(handler("media_import_from_url")(ctx({ url: "https://request.example/image" }))).rejects.toBe(failure);
    expect(deps.storage.upload).toHaveBeenCalledOnce();
    expect(deps.storage.resolvePublicUrls).not.toHaveBeenCalled();
  });
});

it("A large local video writes before pulling the next chunk.", async () => {
  const root = await filesystem.mkdtemp(join(tmpdir(), "media-stream-test-"));
  try {
    const { deps, ctx, handler } = fixture();
    const first = Buffer.alloc(64 * 1024 + 3); first.write("ftypqt  ", 4);
    first.set([0x11, 0x22, 0x33], 64 * 1024);
    const second = Buffer.from("video remainder");
    const expected = Buffer.concat([first, second]);
    let acknowledged = false;
    const staging = createStagedFileAdapter({
      filesystem: { ...filesystem, open: async (...args: Parameters<typeof filesystem.open>) => {
        const file = await filesystem.open(...args);
        if (args[1] === "wx") {
          const write = file.writeFile.bind(file);
          vi.spyOn(file, "writeFile").mockImplementation(async data => { await write(data); acknowledged = true; });
        }
        return file;
      } },
      withTempRoot: async ({ work }) => { try { return await work({ root }); } finally { await filesystem.rm(root, { recursive: true, force: true }); } },
      sniffContentType: () => "video/quicktime",
    });
    deps.storage.canUploadStagedVideo.mockResolvedValue(true);
    deps.source.ordinaryMaxBytes = 16;
    deps.source.resolveLocal.mockReturnValue({ rootPath: "/site", relativePath: "clips/clip.mov" });
    deps.source.validateBytes.mockReturnValue("video/quicktime");
    deps.source.readLocal.mockImplementation(async () => { throw new Error("whole-file read"); });
    deps.storage.upload.mockImplementation(async () => { throw new Error("byte upload"); });
    deps.source.withStagedFile.mockImplementation(staging.withStagedFile);
    deps.source.withLocalStream.mockImplementation(async ({ consume }) => consume({ length: expected.length, chunks: (async function* () {
      yield first;
      expect(acknowledged).toBe(true);
      yield second;
    })() }));
    deps.storage.uploadStagedVideo.mockImplementation(async ({ input }) => {
      const chunks = [];
      for await (const chunk of input.staged.openChunks({})) chunks.push(chunk);
      expect(Buffer.concat(chunks)).toEqual(expected);
      expect(input.staged.sha256).toBe(createHash("sha256").update(expected).digest("hex"));
      expect(input.staged.byteLength).toBe(expected.length);
      expect(input.provenance).toEqual({ kind: "upload", path: "clips/clip.mov" });
      expect(input.createdByPrincipal).toBe("agent");
      return { media };
    });
    expect(await handler("media_import_local_file")(ctx({ root: "site", path: "clips/clip.mov" })))
      .toMatchObject({ media: { id: "asset", sourceUrl: "", publicUrl: "https://public.example/picture" } });
    expect(deps.source.readLocal).not.toHaveBeenCalled();
    expect(deps.storage.upload).not.toHaveBeenCalled();
    deps.source.validateBytes.mockReturnValue("image/png");
    deps.source.withStagedFile.mockClear();
    deps.storage.uploadStagedVideo.mockClear();
    await expect(handler("media_import_local_file")(ctx({ root: "site", path: "large.png" }))).rejects.toThrow("exceeds the 16-byte import limit");
    expect(deps.source.withStagedFile).not.toHaveBeenCalled();
    expect(deps.source.readLocal).not.toHaveBeenCalled();
    expect(deps.storage.upload).not.toHaveBeenCalled();
    expect(deps.storage.uploadStagedVideo).not.toHaveBeenCalled();
  } finally { await filesystem.rm(root, { recursive: true, force: true }); }
});

it("refuses mutually exclusive replacement sources before reading either", async () => {
  const { deps, ctx, handler } = fixture();
  await expect(handler("media_replace_file")(ctx({ mediaId: "asset", url: "https://request.example/image", root: "site", path: "image.png" }))).rejects.toThrow();
  expect(deps.source.fetchRemote).not.toHaveBeenCalled();
  expect(deps.source.readLocal).not.toHaveBeenCalled();
  expect(deps.replacement.replace).not.toHaveBeenCalled();
});

it("publishes a replacement example accepted by the exclusive schema and replacement handler", async () => {
  const { deps, ctx } = fixture();
  const registration = buildMediaImportRegistrations({ deps, catalog }).find(({ descriptor }) => descriptor.id === "media_replace_file")!;
  const { inputExample } = registration.descriptor;
  expect(inputExample).toEqual({ mediaId: "example-media", url: "https://cdn.example.com/replacement.png" });
  expect(compileCommandValidator(registration.descriptor, { generateExample: false }).validate(inputExample)).toEqual([]);
  expect(await registration.handler(ctx(inputExample))).toMatchObject({ media: { id: media.id } });
  expect(deps.replacement.findById).toHaveBeenCalledExactlyOnceWith({ id: "example-media" }, {});
  expect(deps.source.readLocal).not.toHaveBeenCalled();
});


it("keeps omitted editorial properties in the storage input", async () => {
  const { deps, ctx, handler } = fixture();
  await handler("media_import_local_file")(ctx({ root: "site", path: "image.png" }));
  expect(deps.storage.upload).toHaveBeenCalledWith({ input: {
    workspaceId: "workspace", bytes, filename: "image.png", contentType: "image/png", provenance: { kind: "upload", path: "image.png" },
    alt: undefined, caption: undefined, description: undefined, createdByPrincipal: "agent",
  } }, { signal: ctx({}).signal });
});

it("the contributed local import collects an ordinary bounded stream in order instead of staging it", async () => {
  const { deps, ctx } = fixture();
  deps.storage.canUploadStagedVideo.mockResolvedValue(true);
  const opened: unknown[] = [];
  const withLocalStream: MediaImportToolDeps["source"]["withLocalStream"] = async ({ consume, ...request }, options) => {
    opened.push([request, options]);
    return consume({ length: bytes.byteLength, chunks: (async function* () { yield bytes.slice(0, 3); yield bytes.slice(3); })() });
  };
  const routed = { ...deps, source: { ...deps.source, withLocalStream } };
  const bindDeps = vi.fn(({ deps }: { deps: { configured: boolean } }, _optional?: Record<string, never>) => {
    if (!deps.configured) throw new Error("wrong host fixture");
    return routed;
  });
  const [registration] = contributeMediaImportTools({ catalog, bindDeps }).build({ configured: true }, {})
    .filter(tool => tool.descriptor.id === "media_import_local_file");
  const input = ctx({ root: "site", path: "image.png" });
  expect(await registration!.handler(input)).toMatchObject({ media: { id: "asset", sha256: "hash", sourceUrl: "", publicUrl: "https://public.example/picture" } });
  expect(bindDeps.mock.calls).toEqual([[{ deps: { configured: true } }, {}]]);
  expect(opened).toEqual([[{ rootPath: "/site", relativePath: "image.png", maxBytes: 50_000_000 }, { signal: input.signal }]]);
  expect(deps.storage.upload).toHaveBeenCalledWith({ input: {
    workspaceId: "workspace", bytes: Buffer.from(bytes), filename: "image.png", contentType: "image/png", createdByPrincipal: "agent",
    alt: undefined, caption: undefined, description: undefined,
    provenance: { kind: "upload", path: "image.png" },
  } }, { signal: input.signal });
  expect(deps.storage.uploadStagedVideo).not.toHaveBeenCalled();
});

it("a successful replace resolves the persisted record's URL and reports its new version", async () => {
  const { deps, ctx, handler } = fixture();
  const saved = { ...media, version: 2, source: { sha256: "new-hash" } };
  deps.replacement.replace.mockResolvedValue(saved);
  const input = ctx({ mediaId: "asset", url: "https://submitted.example/picture" });
  expect(await handler("media_replace_file")(input)).toEqual({ media: {
    id: "asset", title: "Picture", slug: "picture", sha256: "new-hash", version: 2, publicUrl: "https://public.example/picture",
  } });
  expect(deps.storage.resolvePublicUrls).toHaveBeenCalledWith({ assets: [saved] }, {});
});

it.each([
  { state: "absent", description: undefined, expected: {} },
  { state: "cleared", description: "", expected: { description: "" } },
  { state: "written", description: "A rose garden.", expected: { description: "A rose garden." } },
])("file replacement returns the saved $state description and production provenance", async ({ description, expected }) => {
  const { deps, ctx, handler } = fixture();
  const provenance = { kind: "generated" as const, model: "stored-model", provider: "stored-provider" };
  const saved: MediaRecord = { ...media, description, version: 2, createdBy: "original-creator", credit: "Editorial credit",
    source: { sha256: "new-hash", provenance } };
  deps.replacement.replace.mockResolvedValue(saved);
  const result = await handler("media_replace_file")(ctx({ mediaId: "asset", url: "https://submitted.example/picture" }));
  expect(result).toStrictEqual({ media: { id: "asset", slug: "picture", title: "Picture", version: 2,
    sha256: "new-hash", publicUrl: "https://public.example/picture", source: provenance, ...expected } });
  expect(JSON.parse(JSON.stringify(result))).toStrictEqual(result);
  expect(saved.createdBy).toBe("original-creator");
  expect(saved.credit).toBe("Editorial credit");
});

it("replacement preview retains an explicit description clear and omits unknown provenance", async () => {
  const { deps, ctx } = fixture();
  deps.replacement.replace.mockResolvedValue({ ...media, description: "", version: 2 });
  const imageCodec: ImageCodecPort = {
    inspect: async () => { throw new Error("preview must only encode"); },
    encode: async () => ({ bytes: Uint8Array.from([7, 8, 9]), width: 64, height: 32 }),
    encodeTiles: async () => { throw new Error("preview must not tile"); },
  };
  const registration = buildMediaImportRegistrations({ deps: { ...deps, imageCodec }, catalog })
    .find(({ descriptor }) => descriptor.id === "media_replace_file")!;
  const result = await registration.handler(ctx({ mediaId: "asset", url: "https://submitted.example/picture" })) as {
    content: [{ type: string; text: string }, { type: string; mimeType: string; data: string }];
  };
  expect(JSON.parse(result.content[0].text)).toStrictEqual({ media: { id: "asset", slug: "picture", title: "Picture", version: 2,
    sha256: "hash", publicUrl: "https://public.example/picture", description: "" } });
  expect(result.content[1]).toEqual({ type: "image", mimeType: "image/webp", data: "BwgJ", title: "Picture", href: "https://public.example/picture" });
});

it("a missing or trashed replacement target is refused before any source is read", async () => {
  for (const found of [null, { ...media, status: "trash" as const }]) {
    const { deps, ctx, handler } = fixture();
    deps.replacement.findById.mockResolvedValue(found as never);
    await expect(handler("media_replace_file")(ctx({ mediaId: "asset", url: "https://request.example/image" })))
      .rejects.toThrow("Media was not found or is in Trash; restore it before replacing its file.");
    expect(deps.source.fetchRemote).not.toHaveBeenCalled();
    expect(deps.replacement.replace).not.toHaveBeenCalled();
  }
});

it("a replaced asset with no public URL reports a null URL", async () => {
  const { deps, ctx, handler } = fixture();
  deps.storage.resolvePublicUrls.mockResolvedValue(new Map());
  expect(await handler("media_replace_file")(ctx({ mediaId: "asset", url: "https://submitted.example/picture" })))
    .toMatchObject({ media: { id: "asset", publicUrl: null } });
});

it("an editorial title names the local upload, and URL and local imports both report the upload to the tracker", async () => {
  const { deps, ctx } = fixture();
  const tracker = { capture: vi.fn(async () => {}), error: vi.fn(), trace: vi.fn(), metric: vi.fn() };
  const tracked = { ...deps, tracker };
  const registrations = buildMediaImportRegistrations({ deps: tracked, catalog });
  const handler = (id: string) => registrations.find(({ descriptor }) => descriptor.id === id)!.handler;
  await handler("media_import_local_file")(ctx({ root: "site", path: "nested/image.png", title: "Spring launch: hero" }));
  expect(deps.storage.upload).toHaveBeenCalledWith({ input: expect.objectContaining({ filename: "Spring launch: hero.imported" }) }, { signal: ctx({}).signal });
  await handler("media_import_from_url")(ctx({ url: "https://request.example/image" }));
  expect(tracker.capture.mock.calls).toEqual([
    [{ name: "media_uploaded", userId: "agent" }, { properties: expect.objectContaining({ kind: "image", source: "assistant" }) }],
    [{ name: "media_uploaded", userId: "agent" }, { properties: expect.objectContaining({ kind: "image", source: "assistant" }) }],
  ]);
});

it("an over-limit local file whose stream ends before its checked length is refused and nothing is staged", async () => {
  const { deps, ctx, handler } = fixture();
  deps.storage.canUploadStagedVideo.mockResolvedValue(true);
  deps.source.withLocalStream.mockImplementation(async ({ consume }) =>
    consume({ length: deps.source.ordinaryMaxBytes + 1, chunks: (async function* () { yield bytes; })() }));
  await expect(handler("media_import_local_file")(ctx({ root: "site", path: "clip.mov" }))).rejects.toThrow("Local file ended before its checked length.");
  expect(deps.source.withStagedFile).not.toHaveBeenCalled();
  expect(deps.storage.upload).not.toHaveBeenCalled();
});

it("the registered commands each produce a validated discovery example", () => {
  expectCommandConformance(buildMediaImportRegistrations({ deps: fixture().deps, catalog }));
});
