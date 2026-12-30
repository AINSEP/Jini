import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AttachmentStore, StoredAttachment } from '@jini-ai/core/contracts/site/daemon-http';
import { hasJpegSignature } from '@jini-ai/core/primitives';
import { formatByteLimit } from '@jini-ai/core/text';
import { prepareMessageAttachments } from '../../attachment-content.js';
import { attachmentUploadRoutes } from '../attachment-routes.js';
import { ATTACHMENTS_ROUTE_PATH, type AttachmentsHttpDeps } from '../attachments.js';
import { createDiskAttachmentStore } from '../disk-attachment-store.js';
import { fakeDaemonRouteHost } from './fakes/route-host.js';
import { serveRoutes } from './fakes/serve-routes.js';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { while (cleanups.length > 0) await cleanups.pop()?.(); });

async function harness(overrides: Partial<AttachmentsHttpDeps> = {}) {
  const root = await mkdtemp(resolve(tmpdir(), 'jini-avif-'));
  const store = await createDiskAttachmentStore({ uploadDirectory: root }, {});
  cleanups.push(async () => { await store.dispose(); await rm(root, { recursive: true, force: true }); });
  const send = serveRoutes({ routes: attachmentUploadRoutes({ deps: { store, requireSameOrigin: false, ...overrides }, host: fakeDaemonRouteHost() }) });
  const upload = (name: string, body: Uint8Array<ArrayBuffer>) => send(new Request(
    `http://127.0.0.1${ATTACHMENTS_ROUTE_PATH}?batch=${randomUUID()}&name=${encodeURIComponent(name)}`,
    { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body },
  ));
  const files = async () => (await readdir(root, { recursive: true, withFileTypes: true })).filter(entry => entry.isFile()).map(entry => entry.name);
  return { store, upload, files };
}

/** A real AVIF `ftyp` box; the converter is faked, so nothing decodes it. */
const AVIF = Uint8Array.from([0, 0, 0, 0x18, ...new TextEncoder().encode('ftypavif\0\0\0\0mif1miaf')]);
const JPEG = Uint8Array.of(0xff, 0xd8, 0xff, 0xe0, 1, 2, 3);

async function storedBytes(store: AttachmentStore, attachment: StoredAttachment): Promise<Buffer> {
  const resolved = await store.resolveForRun({ ref: attachment.path, runId: 'run-1' });
  return readFile(resolved!.path);
}

describe('AVIF attachments', () => {
  it('stores the converted picture under its new extension and keeps no AVIF file', async () => {
    const convertImage = vi.fn(async () => ({ bytes: JPEG, extension: '.jpg' as const }));
    const { store, upload, files } = await harness({ convertImage });
    const response = await upload('holiday.avif', AVIF);
    expect(response.status).toBe(201);
    const { attachment } = await response.json() as { attachment: StoredAttachment };
    expect(attachment).toMatchObject({ name: 'holiday.jpg', kind: 'image', size: JPEG.byteLength });
    expect(convertImage).toHaveBeenCalledWith({ bytes: Buffer.from(AVIF) });
    expect((await files()).filter(name => name.endsWith('.avif'))).toEqual([]);
    const bytes = await storedBytes(store, attachment);
    expect(hasJpegSignature({ body: bytes })).toBe(true);
  });

  it('says what to do when the picture cannot be converted, and keeps no file', async () => {
    const { upload, files } = await harness({ convertImage: async () => { throw new Error('codec missing'); } });
    const response = await upload('holiday.avif', AVIF);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: {
      code: 'BAD_REQUEST',
      message: 'This AVIF picture could not be converted to a format the assistant can open. Attach it as a JPEG or PNG instead.',
    } });
    expect(await files()).toEqual([]);
  });

  it.each([
    ['maxAttachmentBytes', { maxAttachmentBytes: AVIF.byteLength }],
    ['maxAttachmentBytesFor', { maxAttachmentBytesFor: () => AVIF.byteLength }],
  ])('holds the converted picture to the per-file cap (%s) and keeps no file', async (_name, cap) => {
    const larger = new Uint8Array(AVIF.byteLength + 1);
    larger.set(JPEG);
    const { upload, files } = await harness({ ...cap, convertImage: async () => ({ bytes: larger, extension: '.jpg' as const }) });
    const response = await upload('holiday.avif', AVIF);
    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ error: {
      code: 'PAYLOAD_TOO_LARGE',
      message: `Each attachment must be ${formatByteLimit({ bytes: AVIF.byteLength })} or smaller`,
    } });
    expect(await files()).toEqual([]);
  });

  it('keeps a converted picture that is exactly at the per-file cap', async () => {
    const exact = new Uint8Array(AVIF.byteLength);
    exact.set(JPEG);
    const { upload } = await harness({ maxAttachmentBytes: AVIF.byteLength, convertImage: async () => ({ bytes: exact, extension: '.jpg' as const }) });
    expect((await upload('holiday.avif', AVIF)).status).toBe(201);
  });

  it('stores the AVIF as uploaded when the host passes no converter, and tells the assistant to say so', async () => {
    const { store, upload } = await harness();
    const { attachment } = await (await upload('holiday.avif', AVIF)).json() as { attachment: StoredAttachment };
    expect(attachment).toMatchObject({ name: 'holiday.avif', kind: 'image' });
    const bytes = await storedBytes(store, attachment);
    const prepared = await prepareMessageAttachments(
      { refs: [attachment.path], read: async () => ({ name: attachment.name, mimeType: 'image/avif', bytes, path: '/uploads/holiday.avif' }) },
      { fileAccess: true },
    );
    expect(prepared.images).toEqual([]);
    expect(prepared.notice).toBe('\n\nAttachments to this message:\nholiday.avif: this AVIF picture cannot be opened. Tell the person to attach it as a JPEG or PNG. The file is at /uploads/holiday.avif.');
  });
});
