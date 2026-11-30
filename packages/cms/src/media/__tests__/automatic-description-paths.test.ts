import { expect, test } from "vitest";
import { buildMediaRegistrations } from "../tool-registrations.js";
import { buildPromoteChatAttachmentTool } from "../site/promote-chat-attachment.js";
import { descriptionPathFixture, generationBinding, importBinding, IMAGE_BYTES } from "./automatic-description-paths.fixture.js";

// These tests cross real registration, binding, storage and compare-and-set boundaries.
// Only bytes/credentials/vision are injected; none of the implementation is module-mocked.
test("assistant upload returns the capture outcome and the saved description", async () => {
  const f = descriptionPathFixture();
  const tool = buildMediaRegistrations(f.deps).find(row => row.descriptor.id === "media_upload_asset")!;
  const execution = f.context({ filename: "square.png", contentType: "image/png", dataBase64: Buffer.from(IMAGE_BYTES).toString("base64") });
  const result = await tool.handler(execution);
  expect(result).toMatchObject({ descriptionCapture: { status: "saved" }, media: { description: "A white square.", createdBy: "owner", version: 2, source: { kind: "upload" } } });
  const [stored] = await f.deps.mediaRepo.list({ workspaceId: "site" });
  expect(stored?.description).toBe("A white square.");
  expect(f.describe.mock.calls).toStrictEqual([[{ bytes: IMAGE_BYTES, contentType: "image/png" }, { signal: execution.signal }]]);
});

test("attachment promotion inherits automatic capture failures without losing the uploaded file", async () => {
  const f = descriptionPathFixture();
  f.describe.mockRejectedValue(new Error("secret vision credential"));
  const mediaUploadHandler = buildMediaRegistrations(f.deps).find(row => row.descriptor.id === "media_upload_asset")!.handler;
  const tool = buildPromoteChatAttachmentTool({ mediaUploadHandler, getStore: () => ({ resolveForRun: async () => ({ path: "/attachment", name: "square.png", kind: "image" as const }) }),
    readFile: async () => IMAGE_BYTES, isAttachmentRejected: () => false, encodeBase64: ({ bytes }) => Buffer.from(bytes).toString("base64") });
  const result = await tool.handler(f.context({ attachmentRef: "attachment:current" }));
  expect(result).toMatchObject({ descriptionCapture: { status: "failed", reason: "description-unavailable" }, media: { createdBy: "owner", version: 1 } });
  expect(JSON.stringify(result)).not.toContain("secret");
  const rows = await f.deps.mediaRepo.list({ workspaceId: "site" });
  expect(rows).toHaveLength(1);
  expect(Object.hasOwn(rows[0]!, "description")).toBe(false);
});

test("plugin generation binding captures actual bytes without using the prompt as description or identity", async () => {
  const f = descriptionPathFixture();
  const tool = generationBinding().buildMediaGenerationRegistrations(f.deps, f)[0]!;
  const execution = f.context({ model: "plugin-model", prompt: "A requested scene that differs from these bytes", caption: "Human caption" });
  const result = await tool.handler(execution);
  expect(result).toMatchObject({ model: "plugin-model", provider: "actual-plugin", descriptionCapture: { status: "saved" },
    media: { description: "A white square.", caption: "Human caption", createdBy: "owner", version: 2,
      source: { kind: "generated", model: "plugin-model", provider: "actual-plugin" } } });
  expect(f.describe.mock.calls).toStrictEqual([[{ bytes: IMAGE_BYTES, contentType: "image/png" }, { signal: execution.signal }]]);
  expect((await f.deps.mediaRepo.list({ workspaceId: "site" }))[0]?.description).toBe("A white square.");
});

test.each([
  { id: "media_import_from_url", input: { url: "https://images.example/requested.png" }, source: { kind: "url", url: "https://images.example/final.png" } },
  { id: "media_import_local_file", input: { root: "site", path: "square.png" }, source: { kind: "upload", path: "square.png" } },
])("$id binding captures bytes and carries its outcome independently of origin", async ({ id, input, source }) => {
  const f = descriptionPathFixture();
  const tool = importBinding().buildMediaImportRegistrations({ deps: f.deps, resolvePublicUrls: f.resolvePublicUrls }).find(row => row.descriptor.id === id)!;
  const execution = f.context(input);
  const result = await tool.handler(execution);
  expect(result).toMatchObject({ descriptionCapture: { status: "saved" }, media: { description: "A white square.", createdBy: "owner", version: 2, source } });
  expect(f.describe.mock.calls).toStrictEqual([[{ bytes: IMAGE_BYTES, contentType: "image/png" }, { signal: execution.signal }]]);
  expect((await f.deps.mediaRepo.list({ workspaceId: "site" }))[0]?.description).toBe("A white square.");
});

test("import previews keep capture failures in the text JSON beside the image", async () => {
  const f = descriptionPathFixture();
  f.describe.mockRejectedValue(new Error("private provider details"));
  const deps = { ...f.deps, imageCodec: {
    encode: async () => ({ bytes: new Uint8Array([1, 2]), width: 1, height: 1 }),
    inspect: async () => { throw new Error("Unexpected image inspection"); }, encodeTiles: async () => [],
  } };
  const tool = importBinding().buildMediaImportRegistrations({ deps, resolvePublicUrls: f.resolvePublicUrls }).find(row => row.descriptor.id === "media_import_from_url")!;
  const result = await tool.handler(f.context({ url: "https://images.example/requested.png" }));
  expect(result).toMatchObject({ content: [{ type: "text" }, { type: "image", mimeType: "image/webp", data: "AQI=" }] });
  const envelope = result as { content: [{ text: string }, unknown] };
  expect(JSON.parse(envelope.content[0].text)).toMatchObject({ descriptionCapture: { status: "failed", reason: "description-unavailable" }, media: { version: 1 } });
  expect(envelope.content[0].text).not.toContain("private provider details");
});

test.each(["upload", "generation", "url-import", "local-import"])("%s forwards cancellation to vision and refuses late metadata", async path => {
  const f = descriptionPathFixture();
  const controller = new AbortController();
  f.describe.mockImplementation(async () => { controller.abort(); return { description: "Late automatic text" }; });
  const upload = buildMediaRegistrations(f.deps).find(row => row.descriptor.id === "media_upload_asset")!;
  const generate = generationBinding().buildMediaGenerationRegistrations(f.deps, f)[0]!;
  const imports = importBinding().buildMediaImportRegistrations({ deps: f.deps, resolvePublicUrls: f.resolvePublicUrls });
  const targets = {
    upload: { tool: upload, input: { filename: "square.png", contentType: "image/png", dataBase64: Buffer.from(IMAGE_BYTES).toString("base64") } },
    generation: { tool: generate, input: { model: "plugin-model", prompt: "Draw a scene" } },
    "url-import": { tool: imports.find(row => row.descriptor.id === "media_import_from_url")!, input: { url: "https://images.example/image.png" } },
    "local-import": { tool: imports.find(row => row.descriptor.id === "media_import_local_file")!, input: { root: "site", path: "square.png" } },
  };
  const target = targets[path as keyof typeof targets];
  const result = await target.tool.handler({ ...f.context(target.input), signal: controller.signal });
  expect(result).toMatchObject({ descriptionCapture: { status: "failed", reason: "cancelled" }, media: { version: 1 } });
  expect(f.describe.mock.calls[0]?.[1]).toStrictEqual({ signal: controller.signal });
  const rows = await f.deps.mediaRepo.list({ workspaceId: "site" });
  expect(rows).toHaveLength(1);
  expect(rows[0]?.version).toBe(1);
  expect(Object.hasOwn(rows[0]!, "description")).toBe(false);
});
