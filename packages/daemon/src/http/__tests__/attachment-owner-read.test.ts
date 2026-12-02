import { expect, it, vi } from "vitest";
import { readChatAttachmentForOwner, type AttachmentReadPorts } from "../attachment-owner-read.js";
import { isNativeMessageImage, prepareMessageAttachments } from "../../attachment-content.js";

const ref = "attachment:12345678";
const record = { id: ref, filePath: "/upload/12345678/file", name: "file", kind: "file", size: 1,
  batchId: "12345678", dev: 1, ino: 2, mtimeMs: 3, ctimeMs: 4, createdAt: 0, ownerId: "owner" };
const stat = { isFile: () => true, dev: 1, ino: 2, size: 1, mtimeMs: 3, ctimeMs: 4 };
function ports(sidecar: object = record, bytes = new Uint8Array([7])) {
  const info = { ...stat, size: bytes.byteLength };
  const handle = { stat: vi.fn(async () => info),
    read: vi.fn(async ({ buffer }: { buffer: Uint8Array; position: number; length: number }) => { buffer.set(bytes.subarray(0, buffer.byteLength)); return { bytesRead: buffer.byteLength }; }),
    readFile: vi.fn(async () => bytes), close: vi.fn(async () => {}) };
  const io: AttachmentReadPorts = { readSidecarText: async () => JSON.stringify(sidecar), realpath: async ({ path }) => path,
    lstat: vi.fn(async () => info), openNoFollow: vi.fn(async () => handle) };
  return { io, handle };
}

it("an ownerless or differently owned attachment never opens", async () => {
  const { ownerId, ...ownerless } = record;
  for (const sidecar of [ownerless, { ...record, ownerId: "other" }]) {
    const { io, handle } = ports(sidecar);
    expect(await readChatAttachmentForOwner({ uploadDirectory: "/upload", ref, ownerId, io }, { selectRead: () => "prefix", maxFullBytes: 1 })).toEqual({ ok: false, refusal: "not-owner" });
    expect(handle.read).not.toHaveBeenCalled();
    expect(io.openNoFollow).not.toHaveBeenCalled();
    expect(io.lstat).not.toHaveBeenCalled();
  }
});
it("an identity change at open refuses before bytes and still closes", async () => {
  const { io, handle } = ports();
  handle.stat.mockResolvedValue({ ...stat, ino: 99 });
  expect(await readChatAttachmentForOwner({ uploadDirectory: "/upload", ref, ownerId: "owner", io }, { selectRead: () => "prefix", maxFullBytes: 1 })).toEqual({ ok: false, refusal: "integrity" });
  expect(handle.read).not.toHaveBeenCalled();
  expect(handle.readFile).not.toHaveBeenCalled();
  expect(handle.close).toHaveBeenCalledTimes(1);
});
it("an over-cap native image gets a verified prefix but no full read", async () => {
  const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const { io, handle } = ports({ ...record, size: bytes.byteLength }, bytes);
  const selectRead = vi.fn(() => "full" as const);
  expect(await readChatAttachmentForOwner({ uploadDirectory: "/upload", ref, ownerId: "owner", io }, { selectRead, maxFullBytes: bytes.byteLength - 1 })).toEqual({ ok: false, refusal: "too-large" });
  expect(handle.read).toHaveBeenCalledExactlyOnceWith({ buffer: bytes, position: 0, length: bytes.byteLength });
  expect(selectRead).toHaveBeenCalledExactlyOnceWith({ prefix: bytes }, {});
  expect(handle.readFile).not.toHaveBeenCalled();
  expect(handle.close).toHaveBeenCalledTimes(1);
});
it("delivery reads only a video prefix and delivers an admitted PNG as exact base64 pixels", async () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const video = new Uint8Array(64 * 1024 + 1);
  video.set([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70]);
  for (const bytes of [video, png]) {
    const { io, handle } = ports({ ...record, size: bytes.byteLength }, bytes);
    if (bytes === video) handle.readFile.mockRejectedValue(new Error("video payload must not be read"));
    const mimeType = bytes === png ? "image/png" : "video/mp4";
    const result = await prepareMessageAttachments({ refs: [ref], read: async () => {
      const read = await readChatAttachmentForOwner({ uploadDirectory: "/upload", ref, ownerId: "owner", io }, {
        selectRead: ({ prefix }) => {
          expect(prefix).toEqual(bytes.subarray(0, 64 * 1024));
          return isNativeMessageImage({ mimeType }) ? "full" : "prefix";
        }, maxFullBytes: png.byteLength,
      });
      if (!read.ok) throw new Error(read.refusal);
      return { name: "file", mimeType, bytes: read.bytes };
    } });
    expect(handle.read).toHaveBeenCalledExactlyOnceWith({ buffer: bytes.subarray(0, 64 * 1024), position: 0, length: Math.min(bytes.byteLength, 64 * 1024) });
    expect(handle.close).toHaveBeenCalledTimes(1);
    if (bytes === png) {
      expect(result.images).toEqual([{ mimeType, data: Buffer.from(png).toString("base64") }]);
      expect(handle.readFile).toHaveBeenCalledTimes(1);
    } else {
      expect(result).toEqual({ images: [], imagePaths: [], notice: "\n\nAttachments to this message:\nfile: video attachments are unsupported by this runtime." });
      expect(handle.readFile).not.toHaveBeenCalled();
    }
  }
});
it("a changed pre-open observation refuses before opening", async () => {
  const { io } = ports();
  io.lstat = vi.fn(async () => ({ ...stat, ino: 99 }));
  expect(await readChatAttachmentForOwner({ uploadDirectory: "/upload", ref, ownerId: "owner", io })).toEqual({ ok: false, refusal: "integrity" });
  expect(io.openNoFollow).not.toHaveBeenCalled();
});

it("treats a missing upload root or unreadable sidecar as an unissued reference without opening data", async () => {
  const missingRoot = ports();
  const readSidecarText = vi.fn<AttachmentReadPorts["readSidecarText"]>().mockRejectedValue(new Error("sidecar unavailable"));
  missingRoot.io.readSidecarText = readSidecarText;
  missingRoot.io.realpath = async () => { throw new Error("upload root absent"); };
  const input = { uploadDirectory: "/upload", ref, ownerId: "owner" };
  expect(await readChatAttachmentForOwner({ ...input, io: missingRoot.io })).toEqual({ ok: false, refusal: "no-record" });
  expect(readSidecarText).not.toHaveBeenCalled();
  expect(missingRoot.io.openNoFollow).not.toHaveBeenCalled();

  const corruptSidecar = ports();
  corruptSidecar.io.readSidecarText = async () => '{"id":';
  expect(await readChatAttachmentForOwner({ ...input, io: corruptSidecar.io })).toEqual({ ok: false, refusal: "no-record" });
  expect(corruptSidecar.io.openNoFollow).not.toHaveBeenCalled();
});

it("refuses bytes when the observed file disappears or cannot be opened", async () => {
  const input = { uploadDirectory: "/upload", ref, ownerId: "owner" };
  const disappeared = ports();
  disappeared.io.lstat = vi.fn<AttachmentReadPorts["lstat"]>().mockRejectedValue(new Error("file missing"));
  expect(await readChatAttachmentForOwner({ ...input, io: disappeared.io })).toEqual({ ok: false, refusal: "integrity" });
  expect(disappeared.io.lstat).toHaveBeenCalledExactlyOnceWith({ path: record.filePath });
  expect(disappeared.io.openNoFollow).not.toHaveBeenCalled();

  const refusedOpen = ports();
  refusedOpen.io.openNoFollow = vi.fn<AttachmentReadPorts["openNoFollow"]>().mockRejectedValue(new Error("file no longer openable"));
  expect(await readChatAttachmentForOwner({ ...input, io: refusedOpen.io })).toEqual({ ok: false, refusal: "integrity" });
  expect(refusedOpen.io.openNoFollow).toHaveBeenCalledExactlyOnceWith({ path: record.filePath });
  expect(refusedOpen.handle.readFile).not.toHaveBeenCalled();
});

it.each([
  ["invalid shape", { ...record, size: "1" }, "record-unreadable"],
  ["another reference", { ...record, id: "attachment:87654321" }, "record-unreadable"],
  ["escaping batch", { ...record, batchId: "../outside", filePath: "/outside/file" }, "record-outside-upload-root"],
  ["another batch's file", { ...record, filePath: "/upload/87654321/file" }, "record-outside-upload-root"],
] as const)("refuses a sidecar with %s before inspecting attachment bytes", async (_label, sidecar, refusal) => {
  const { io } = ports(sidecar);
  expect(await readChatAttachmentForOwner({ uploadDirectory: "/upload", ref, ownerId: "owner", io })).toEqual({ ok: false, refusal });
  expect(io.lstat).not.toHaveBeenCalled();
  expect(io.openNoFollow).not.toHaveBeenCalled();
});

it("rejects an empty principal even when the sidecar records that same empty owner", async () => {
  const { io } = ports({ ...record, ownerId: "" });
  expect(await readChatAttachmentForOwner({ uploadDirectory: "/upload", ref, ownerId: "", io })).toEqual({ ok: false, refusal: "not-owner" });
  expect(io.lstat).not.toHaveBeenCalled();
  expect(io.openNoFollow).not.toHaveBeenCalled();
});

it.each([0, 1, 2, 3])("enforces a two-byte preview cap for a %i-byte attachment", async size => {
  const bytes = new Uint8Array(size).fill(9);
  const { io, handle } = ports({ ...record, size }, bytes);
  const result = await readChatAttachmentForOwner({ uploadDirectory: "/upload", ref, ownerId: "owner", io }, { maxBytes: 2 });
  expect(result).toEqual(size > 2 ? { ok: false, refusal: "too-large" } : { ok: true, bytes });
  expect(io.openNoFollow).toHaveBeenCalledTimes(size > 2 ? 0 : 1);
  expect(handle.readFile).toHaveBeenCalledTimes(size > 2 ? 0 : 1);
  expect(handle.close).toHaveBeenCalledTimes(size > 2 ? 0 : 1);
});

it.each(["-1", "1e400"])("refuses corrupt sidecar size %s even with an infinite preview cap", async size => {
  const { io } = ports();
  // JSON permits an overflowing numeric literal; JSON.stringify(Infinity) would test null instead.
  io.readSidecarText = async () => JSON.stringify(record).replace('"size":1', `"size":${size}`);
  expect(await readChatAttachmentForOwner({ uploadDirectory: "/upload", ref, ownerId: "owner", io }, { maxBytes: Infinity })).toEqual({ ok: false, refusal: "too-large" });
  expect(io.lstat).not.toHaveBeenCalled();
  expect(io.openNoFollow).not.toHaveBeenCalled();
});

it("rejects a full read shorter than the validated descriptor and closes it", async () => {
  const { io, handle } = ports();
  handle.readFile.mockResolvedValue(new Uint8Array());
  expect(await readChatAttachmentForOwner({ uploadDirectory: "/upload", ref, ownerId: "owner", io })).toEqual({ ok: false, refusal: "integrity" });
  expect(handle.read).not.toHaveBeenCalled();
  expect(handle.readFile).toHaveBeenCalledTimes(1);
  expect(handle.close).toHaveBeenCalledTimes(1);
});

it.each(["stat", "read", "readFile"] as const)("propagates a descriptor %s failure and closes the handle", async member => {
  const { io, handle } = ports();
  const failure = new Error(`${member} failed`);
  handle[member].mockRejectedValue(failure);
  await expect(readChatAttachmentForOwner({ uploadDirectory: "/upload", ref, ownerId: "owner", io }, {
    selectRead: () => "full", maxFullBytes: 1,
  })).rejects.toBe(failure);
  expect(handle.close).toHaveBeenCalledTimes(1);
});

it("propagates a descriptor close failure after reading", async () => {
  const { io, handle } = ports();
  const failure = new Error("close failed");
  handle.close.mockRejectedValue(failure);
  await expect(readChatAttachmentForOwner({ uploadDirectory: "/upload", ref, ownerId: "owner", io })).rejects.toBe(failure);
  expect(handle.readFile).toHaveBeenCalledTimes(1);
  expect(handle.close).toHaveBeenCalledTimes(1);
});

it.each(["attachment:../file", "attachment:/file", "attachment:a\\b", "attachment:a\0b", "prefix-attachment:a", "attachment:a!"])("rejects malformed reference %j before filesystem access", async malformed => {
  const { io } = ports();
  io.realpath = vi.fn(io.realpath);
  io.readSidecarText = vi.fn(io.readSidecarText);
  expect(await readChatAttachmentForOwner({ uploadDirectory: "/upload", ref: malformed, ownerId: "owner", io })).toEqual({ ok: false, refusal: "malformed-ref" });
  expect(io.realpath).not.toHaveBeenCalled();
  expect(io.readSidecarText).not.toHaveBeenCalled();
  expect(io.openNoFollow).not.toHaveBeenCalled();
});

it("fails closed when a missing principal meets an ownerless legacy record", async () => {
  const { ownerId: _ownerId, ...ownerless } = record;
  const { io } = ports(ownerless);
  // This is the documented runtime contract violation: undefined must never match undefined.
  // Reflect.apply exercises it without claiming the malformed input satisfies the public TS type.
  const result: unknown = await Reflect.apply(readChatAttachmentForOwner, undefined, [{ uploadDirectory: "/upload", ref, ownerId: undefined, io }]);
  expect(result).toEqual({ ok: false, refusal: "not-owner" });
  expect(io.lstat).not.toHaveBeenCalled();
  expect(io.openNoFollow).not.toHaveBeenCalled();
});
