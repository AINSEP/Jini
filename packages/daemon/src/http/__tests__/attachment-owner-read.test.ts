import { expect, it, vi } from "vitest";
import { isChatAttachmentSidecarShape, readChatAttachmentForOwner, type AttachmentReadPorts } from "../attachment-owner-read.js";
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

it.each([null, undefined, 'record', [], 1, true])("rejects a non-record sidecar (%s)", raw => {
  expect(isChatAttachmentSidecarShape({ raw })).toBe(false);
});

it.each([
  ['id', 1], ['filePath', null], ['name', false], ['kind', 3], ['size', '1'],
  ['batchId', []], ['dev', '1'], ['ino', null], ['createdAt', 'now'],
  ['mtimeMs', '3'], ['ctimeMs', null], ['ownerId', 7],
])("refuses a sidecar with an invalid %s before inspecting the attachment", async (key, value) => {
  const sidecar = { ...record, [key as string]: value };
  expect(isChatAttachmentSidecarShape({ raw: sidecar })).toBe(false);
  const { io } = ports(sidecar);
  expect(await readChatAttachmentForOwner({ uploadDirectory: '/upload', ref, ownerId: 'owner', io }))
    .toEqual({ ok: false, refusal: 'record-unreadable' });
  expect(io.lstat).not.toHaveBeenCalled();
  expect(io.openNoFollow).not.toHaveBeenCalled();
});

it.each(['attachment:../file', 'attachment:12345678/file', 'attachment:', 'other:12345678'])
  ('rejects malformed ref %s before reading any sidecar', async malformed => {
    const { io } = ports();
    const readSidecarText = vi.fn(io.readSidecarText);
    io.readSidecarText = readSidecarText;
    expect(await readChatAttachmentForOwner({ uploadDirectory: '/upload', ref: malformed, ownerId: 'owner', io }))
      .toEqual({ ok: false, refusal: 'malformed-ref' });
    expect(readSidecarText).not.toHaveBeenCalled();
    expect(io.openNoFollow).not.toHaveBeenCalled();
  });

it.each([
  { ...record, id: 'attachment:87654321' },
  { ...record, batchId: './12345678' },
  { ...record, filePath: '/outside/file' },
])('refuses a forged sidecar identity or path ($id, $batchId, $filePath)', async sidecar => {
  const { io } = ports(sidecar);
  expect(await readChatAttachmentForOwner({ uploadDirectory: '/upload', ref, ownerId: 'owner', io }))
    .toEqual({ ok: false, refusal: sidecar.id !== ref ? 'record-unreadable' : 'record-outside-upload-root' });
  expect(io.lstat).not.toHaveBeenCalled();
  expect(io.openNoFollow).not.toHaveBeenCalled();
});

it('an empty owner cannot read even a record whose owner is also empty', async () => {
  const { io } = ports({ ...record, ownerId: '' });
  expect(await readChatAttachmentForOwner({ uploadDirectory: '/upload', ref, ownerId: '', io }))
    .toEqual({ ok: false, refusal: 'not-owner' });
  expect(io.lstat).not.toHaveBeenCalled();
});

it('an omitted caller identity cannot match a legacy ownerless record at the JavaScript boundary', async () => {
  const { ownerId: _owner, ...ownerless } = record;
  const { io } = ports(ownerless);
  expect(await readChatAttachmentForOwner({ uploadDirectory: '/upload', ref, ownerId: undefined as unknown as string, io }))
    .toEqual({ ok: false, refusal: 'not-owner' });
  expect(io.lstat).not.toHaveBeenCalled();
  expect(io.openNoFollow).not.toHaveBeenCalled();
});

it('legacy sidecars without timestamps still read the verified descriptor and close it', async () => {
  const { mtimeMs: _mtime, ctimeMs: _ctime, ...legacy } = record;
  const { io, handle } = ports(legacy);
  expect(await readChatAttachmentForOwner({ uploadDirectory: '/upload', ref, ownerId: 'owner', io }))
    .toEqual({ ok: true, bytes: new Uint8Array([7]) });
  expect(io.openNoFollow).toHaveBeenCalledExactlyOnceWith({ path: record.filePath });
  expect(handle.readFile).toHaveBeenCalledTimes(1);
  expect(handle.close).toHaveBeenCalledTimes(1);
});

it.each([0, 1, 2])('enforces the preview size cap at %i bytes', async maxBytes => {
  const { io, handle } = ports();
  const result = await readChatAttachmentForOwner({ uploadDirectory: '/upload', ref, ownerId: 'owner', io }, { maxBytes });
  expect(result).toEqual(maxBytes === 0 ? { ok: false, refusal: 'too-large' } : { ok: true, bytes: new Uint8Array([7]) });
  expect(handle.readFile).toHaveBeenCalledTimes(maxBytes === 0 ? 0 : 1);
});

it('rejects a short descriptor read and closes the descriptor', async () => {
  const { io, handle } = ports();
  handle.readFile.mockResolvedValue(new Uint8Array());
  expect(await readChatAttachmentForOwner({ uploadDirectory: '/upload', ref, ownerId: 'owner', io }))
    .toEqual({ ok: false, refusal: 'integrity' });
  expect(handle.close).toHaveBeenCalledTimes(1);
});

it.each(['stat', 'readFile', 'close'] as const)('propagates a descriptor %s fault and attempts close once', async operation => {
  const { io, handle } = ports();
  const failure = new Error(`${operation} failed`);
  handle[operation].mockRejectedValue(failure);
  await expect(readChatAttachmentForOwner({ uploadDirectory: '/upload', ref, ownerId: 'owner', io })).rejects.toBe(failure);
  expect(handle.close).toHaveBeenCalledTimes(1);
});
