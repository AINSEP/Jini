/**
 * Covers `attachments.ts` at three levels:
 *
 * - the pure helpers (`sanitizeAttachmentName`, `detectAttachmentKind`, `isUnchangedAttachment`,
 *   `writeBoundedAttachmentBody`) directly;
 * - `createDiskAttachmentStore` against a real temp filesystem, including the security properties
 *   that are the whole point of the store (opaque capability ids, forged renderer metadata being
 *   discarded, one-time claim, symlink retargeting, quota race safety);
 * - `attachmentUploadRoutes`/`attachmentCleanupRoutes` over a real `express()` app on `app.listen(0)` driven by real
 *   `fetch`, which is what proves the status-code mapping and the concurrency limiter as a caller
 *   actually experiences them.
 *
 * Ported from `examples/reference-web`'s `playground-attachment-registry.test.ts` (5 cases) and the
 * "playground upload boundaries" cases in its `playground-request.test.ts` (2 cases) when that
 * host-local implementation was generalized into this package.
 */
import { mountAttachmentRoutes, mountRoutes, testRouteHost } from './fakes/mount-attachments.js';
import type { Server } from 'node:http';
import { createRouteTestErrors, injectedRecordingReporter } from './fakes/route-host.js';
import type { RouteErrorPorts } from '@jini-ai/core/contracts/server';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import {
  appendFile,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  rmdir,
  stat,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import express from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLocalTestOrigin } from './fixtures/local-origin.js';
import type { ChatAttachment } from '@jini-ai/chat';
import { ATTACHMENTS_ROUTE_PATH, handleAttachmentUpload, sanitizeAttachmentName, type AttachmentsHttpDeps } from '../attachments.js';
import type { StoredAttachment } from '@jini-ai/core/contracts/site/daemon-http';
import { AttachmentRejectedError } from '../attachment-types.js';
import { attachmentSidecarFileName, loadPersistedAttachments, parsePersistedAttachment, prepareAttachmentStorage, removeUnadoptedUploads } from '../attachment-persistence.js';
import { createDiskAttachmentStore } from '../disk-attachment-store.js';
import { hasAvifSignature, hasGifSignature, hasJpegSignature, hasPngSignature, hasWebpSignature } from '@jini-ai/core/primitives';
import { detectAttachmentKind } from '../attachment-signatures.js';
import { isUnchangedAttachment, reserveAttachmentRecords, verifyClaimedAttachments, type AttachmentRecord } from '../attachment-records.js';
import { stageAttachmentClaim } from '../attachment-staging.js';
import { writeBoundedAttachmentBody } from '../attachment-body.js';
import type { AttachmentStore } from '@jini-ai/core/contracts/site/daemon-http';
import type { CreateDiskAttachmentStoreOptions } from '../attachment-store-types.js';

// ---------------------------------------------------------------------------
// Both public attachment names must expose the same fields.
// ---------------------------------------------------------------------------

/** Core owns the shared fields. Keep these public-entry assignments to catch a package barrel
 * accidentally dropping a field or diverging from the shared contract. */
const _storedIsChatAttachment: ChatAttachment = {
  path: 'attachment:1',
  name: 'a.png',
  kind: 'image',
  size: 1,
  order: 0,
} satisfies StoredAttachment;
const _chatIsStoredAttachment: StoredAttachment = _storedIsChatAttachment;
void _chatIsStoredAttachment;

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
  vi.restoreAllMocks();
});

async function tempDirectory(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), 'jini-attachments-'));
  cleanups.push(async () => {
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

async function diskStore(
  options: Omit<CreateDiskAttachmentStoreOptions, 'uploadDirectory'> = {},
): Promise<{ root: string; store: AttachmentStore }> {
  const root = await tempDirectory();
  const store = await createDiskAttachmentStore({ uploadDirectory: root }, options);
  cleanups.push(() => store.dispose());
  return { root, store };
}

/** Writes a file into a batch directory and registers it, the way the upload route does.
 *  `ownerId` mirrors `AttachmentsHttpDeps.resolveOwnerId`'s output for that request — omitted
 *  registers the attachment ownerless, matching every pre-existing call site in this file. */
async function stage(
  store: AttachmentStore,
  batchId: string,
  fileName: string,
  contents: string | Buffer,
  ownerId?: string,
): Promise<{ attachment: StoredAttachment; filePath: string; batchDirectory: string }> {
  const batchDirectory = await store.createBatchDirectory({ batchId });
  const filePath = resolve(batchDirectory, fileName);
  await writeFile(filePath, contents, { mode: 0o600 });
  const attachment = await store.register({
    input: {
      batchId,
      path: filePath,
      name: fileName,
      kind: 'file',
      size: Buffer.byteLength(contents as string),
      ...(ownerId === undefined ? {} : { ownerId }),
    }
  });
  return { attachment, filePath, batchDirectory };
}

interface Harness {
  readonly url: string;
  readonly deps: AttachmentsHttpDeps;
}

async function harness(
  overrides: Partial<AttachmentsHttpDeps> & {
    store?: AttachmentStore;
    /** Told of every incident the host's injected reporter takes; a fresh recorder by default. */
    recordIncident?: ReturnType<typeof vi.fn>;
    errors?: RouteErrorPorts;
  } = {},
): Promise<Harness & { store: AttachmentStore; recordIncident: ReturnType<typeof vi.fn> }> {
  const { errors, recordIncident = vi.fn(), ...depOverrides } = overrides;
  const store = overrides.store ?? (await diskStore()).store;
  const deps: AttachmentsHttpDeps = {
    store,
    // Off by default here: `isLocalSameOrigin` is exercised by its own test below, and every other
    // case in this file is about upload/cleanup behavior rather than the CSRF guard.
    requireSameOrigin: false,
    ...depOverrides,
  };
  const app = express();
  // Mounted app-wide, before the route pack, exactly as a real host does (`compose-jini-kernel.ts`
  // does this for every daemon). `DELETE` needs it, and having it present is also what makes the
  // "body already drained" case below a genuine reproduction rather than a contrived one.
  app.use(express.json());
  const { adapter: adapter, portRef: adapterPortRef } = createLocalTestOrigin({}, { port: 0 });
  mountAttachmentRoutes({ app, deps, adapter: { ...adapter, ...(errors ? { errors } : {}) } }, errors ? {} : { reportInternalError: injectedRecordingReporter({ record: recordIncident }) });
  const server: Server = app.listen(0);
  await new Promise((ready) => server.once('listening', ready));
  const { port } = server.address() as { port: number };
  adapterPortRef.current = port;
  cleanups.push(
    () => new Promise<void>((closed) => {
      server.close(() => closed());
    }),
  );
  return { url: `http://127.0.0.1:${port}${ATTACHMENTS_ROUTE_PATH}`, deps, store, recordIncident };
}

async function upload(
  url: string,
  init: { batch?: string | undefined; name?: string | undefined; body?: string | Uint8Array<ArrayBuffer> | undefined; contentType?: string | undefined },
): Promise<Response> {
  const query = new URLSearchParams();
  if (init.batch !== undefined) query.set('batch', init.batch);
  if (init.name !== undefined) query.set('name', init.name);
  return fetch(`${url}?${query.toString()}`, {
    method: 'POST',
    headers: { 'content-type': init.contentType ?? 'application/octet-stream' },
    body: init.body ?? 'contents',
  });
}

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * The real leading `ftyp` box of a genuine AVIF file — the same bytes the CMS package's
 * `content-type-sniffer.test.ts` pins for its own "a real AVIF ftyp box is image/avif, NOT
 * video/mp4" regression test, reused here rather than re-captured so both sniffers are proven
 * against one identical real-world fixture.
 */
const AVIF_FTYP_BOX = new Uint8Array([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66, 0x00, 0x00, 0x00, 0x00,
  0x6d, 0x69, 0x66, 0x31, 0x6d, 0x69, 0x61, 0x66, 0x00, 0x00, 0x01, 0x68, 0x6d, 0x65, 0x74, 0x61,
]);

/**
 * Builds an ISO-BMFF `ftyp` box with a chosen major brand and compatible-brand list, mirroring
 * `content-type-sniffer.test.ts`'s own `ftypBytes` helper byte-for-byte: a 4-byte big-endian box
 * size, the literal `ftyp` tag, a 4-byte major brand, a 4-byte minor version, then one 4-byte entry
 * per compatible brand. The declared size is computed from the actual content so the box is
 * self-consistent — `hasAvifSignature` bounds its compatible-brand scan by that field.
 */
function ftypBytes(majorBrand: string, compatibleBrands: readonly string[]): Uint8Array {
  const boxLength = 16 + compatibleBrands.length * 4;
  const bytes = new Uint8Array(boxLength + 8); // + trailing non-ftyp payload, as a real file has
  bytes.set([(boxLength >> 24) & 0xff, (boxLength >> 16) & 0xff, (boxLength >> 8) & 0xff, boxLength & 0xff], 0);
  bytes.set(new TextEncoder().encode('ftyp'), 4);
  bytes.set(new TextEncoder().encode(majorBrand), 8);
  compatibleBrands.forEach((brand, index) => bytes.set(new TextEncoder().encode(brand), 16 + index * 4));
  return bytes;
}

// ---------------------------------------------------------------------------
// sanitizeAttachmentName
// ---------------------------------------------------------------------------

describe('sanitizeAttachmentName', () => {
  it('strips path components and control characters and falls back for unusable input', () => {
    expect(sanitizeAttachmentName({ requestedName: '../../evil\nname?.png' })).toBe('evil_name_.png');
    expect(sanitizeAttachmentName({ requestedName: '???' })).toBe('___');
    expect(sanitizeAttachmentName({ requestedName: null })).toBe('attachment');
    expect(sanitizeAttachmentName({ requestedName: '' })).toBe('attachment');
    // A name that sanitizes to nothing at all must still yield a usable basename.
    expect(sanitizeAttachmentName({ requestedName: '/' })).toBe('attachment');
  });
});

// ---------------------------------------------------------------------------
// detectAttachmentKind
// ---------------------------------------------------------------------------

describe('detectAttachmentKind', () => {
  it('recognizes each image signature from its leading bytes', () => {
    expect(detectAttachmentKind({ body: PNG })).toBe('image');
    expect(detectAttachmentKind({ body: Uint8Array.from([0xff, 0xd8, 0xff]) })).toBe('image');
    expect(detectAttachmentKind({ body: new TextEncoder().encode('GIF87a') })).toBe('image');
    expect(detectAttachmentKind({ body: new TextEncoder().encode('GIF89a') })).toBe('image');
    expect(detectAttachmentKind({ body: new TextEncoder().encode('RIFF0000WEBP') })).toBe('image');
    expect(detectAttachmentKind({ body: AVIF_FTYP_BOX })).toBe('image');
  });

  it('treats anything whose signature does not match as a plain file', () => {
    expect(detectAttachmentKind({ body: new TextEncoder().encode('plain text') })).toBe('file');
    expect(detectAttachmentKind({ body: new Uint8Array() })).toBe('file');
  });

  /**
   * Regression: a real `.avif` upload used to come back `kind: 'file'` because
   * `detectAttachmentKind` only sniffed PNG/JPEG/GIF/WEBP — the exact defect Leona reported
   * (`ai-caps.avif` fell back to the modal's "preview not available" view). Also proves the fix does
   * NOT repeat the 2026-09-06 media-sniffer regression: a plain MP4, which shares AVIF's `ftyp` tag,
   * must stay `'file'` rather than being misclassified as an image.
   */
  it('recognizes AVIF by its ISO-BMFF brand, without misclassifying a plain MP4 as an image', () => {
    expect(detectAttachmentKind({ body: AVIF_FTYP_BOX })).toBe('image');
    expect(detectAttachmentKind({ body: ftypBytes('mif1', ['mif1', 'avif']) })).toBe('image');
    expect(detectAttachmentKind({ body: ftypBytes('avis', ['avis', 'avif']) })).toBe('image');
    expect(detectAttachmentKind({ body: ftypBytes('isom', ['isom', 'mp41']) })).toBe('file');
    expect(detectAttachmentKind({ body: ftypBytes('mp42', []) })).toBe('file');
  });

  it('rejects a signature that matches an image prefix but then diverges', () => {
    // Each case below makes exactly one byte of one signature wrong, so a comparison being dropped
    // from any of the four checks shows up here rather than passing by accident.
    const png = (...bytes: number[]) => Uint8Array.from([...bytes, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(detectAttachmentKind({ body: png(0x00, 0x50, 0x4e, 0x47) })).toBe('file');
    expect(detectAttachmentKind({ body: png(0x89, 0x00, 0x4e, 0x47) })).toBe('file');
    expect(detectAttachmentKind({ body: png(0x89, 0x50, 0x00, 0x47) })).toBe('file');
    expect(detectAttachmentKind({ body: png(0x89, 0x50, 0x4e, 0x00) })).toBe('file');
    expect(detectAttachmentKind({ body: Uint8Array.from([0xff]) })).toBe('file');
    expect(detectAttachmentKind({ body: Uint8Array.from([0xff, 0x00, 0xff]) })).toBe('file');
    expect(detectAttachmentKind({ body: Uint8Array.from([0xff, 0xd8, 0x00]) })).toBe('file');
    expect(detectAttachmentKind({ body: new TextEncoder().encode('RIFF0000XXXX') })).toBe('file');
    expect(detectAttachmentKind({ body: new TextEncoder().encode('XXXX0000WEBP') })).toBe('file');
  });
});

// ---------------------------------------------------------------------------
// The per-format signature predicates detectAttachmentKind is built from
// ---------------------------------------------------------------------------

describe('hasPngSignature', () => {
  it.each([4, 5, 6, 7])('rejects a PNG prefix with a corrupted signature byte at offset %i', (offset) => {
    const body = Uint8Array.from(PNG);
    body[offset] = 0;
    expect(hasPngSignature({ body })).toBe(false);
    expect(detectAttachmentKind({ body })).toBe('file');
  });

  it('matches only a well-formed PNG signature', () => {
    expect(hasPngSignature({ body: PNG })).toBe(true);
    expect(hasPngSignature({ body: Uint8Array.from([0x89, 0x50, 0x4e]) })).toBe(false); // too short
    expect(hasPngSignature({ body: Uint8Array.from([0x00, 0x50, 0x4e, 0x47, 0, 0, 0, 0]) })).toBe(false);
  });
});

describe('hasJpegSignature', () => {
  it('matches only the JPEG start-of-image marker', () => {
    expect(hasJpegSignature({ body: Uint8Array.from([0xff, 0xd8, 0xff]) })).toBe(true);
    expect(hasJpegSignature({ body: Uint8Array.from([0xff, 0xd8]) })).toBe(false); // too short
    expect(hasJpegSignature({ body: Uint8Array.from([0xff, 0x00, 0xff]) })).toBe(false);
  });
});

describe('hasGifSignature', () => {
  it('matches only GIF87a or GIF89a', () => {
    expect(hasGifSignature({ body: new TextEncoder().encode('GIF87a') })).toBe(true);
    expect(hasGifSignature({ body: new TextEncoder().encode('GIF89a') })).toBe(true);
    expect(hasGifSignature({ body: new TextEncoder().encode('GIF88a') })).toBe(false);
    expect(hasGifSignature({ body: new TextEncoder().encode('GIF8') })).toBe(false); // too short
  });
});

describe('hasWebpSignature', () => {
  it('matches only a RIFF container whose form type is WEBP', () => {
    expect(hasWebpSignature({ body: new TextEncoder().encode('RIFF0000WEBP') })).toBe(true);
    expect(hasWebpSignature({ body: new TextEncoder().encode('RIFF0000XXXX') })).toBe(false);
    expect(hasWebpSignature({ body: new TextEncoder().encode('XXXX0000WEBP') })).toBe(false);
    expect(hasWebpSignature({ body: new TextEncoder().encode('RIFF0000WEB') })).toBe(false); // too short
  });
});

describe('hasAvifSignature', () => {
  it('matches a real AVIF ftyp box', () => {
    expect(hasAvifSignature({ body: AVIF_FTYP_BOX })).toBe(true);
  });

  it('matches via the major brand directly', () => {
    expect(hasAvifSignature({ body: ftypBytes('avif', []) })).toBe(true);
  });

  it('matches an AVIF whose major brand is the generic mif1, via its compatible brands', () => {
    expect(hasAvifSignature({ body: ftypBytes('mif1', ['mif1', 'avif']) })).toBe(true);
  });

  it('matches an AVIF image sequence (avis brand)', () => {
    expect(hasAvifSignature({ body: ftypBytes('avis', ['avis', 'avif']) })).toBe(true);
  });

  it('does not match a plain MP4 — same ftyp tag, no AVIF brand anywhere', () => {
    expect(hasAvifSignature({ body: ftypBytes('isom', ['isom', 'mp41']) })).toBe(false);
    expect(hasAvifSignature({ body: ftypBytes('mp42', []) })).toBe(false);
  });

  it('does not match HEIC, which is ISO-BMFF but declares no AVIF brand', () => {
    expect(hasAvifSignature({ body: ftypBytes('heic', ['mif1', 'heic']) })).toBe(false);
  });

  it('does not match a non-ftyp file at all', () => {
    expect(hasAvifSignature({ body: new TextEncoder().encode('plain text') })).toBe(false);
    expect(hasAvifSignature({ body: new Uint8Array() })).toBe(false);
  });

  it('never throws on an ftyp box truncated mid-brand', () => {
    expect(hasAvifSignature({ body: Uint8Array.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76]) })).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// isUnchangedAttachment
// ---------------------------------------------------------------------------

describe('isUnchangedAttachment', () => {
  const recorded = { filePath: '/uploads/batch/a.bin', dev: 1, ino: 2, size: 3, mtimeMs: 4, ctimeMs: 5 };
  const observed = { isRegularFile: true, dev: 1, ino: 2, size: 3, mtimeMs: 4, ctimeMs: 5, canonicalPath: recorded.filePath };

  it('accepts a file whose identity is unchanged since registration', () => {
    expect(isUnchangedAttachment({ recorded, observed })).toBe(true);
  });

  it('rejects every single-field divergence, including one no real filesystem test can stage', () => {
    expect(isUnchangedAttachment({ recorded, observed: { ...observed, isRegularFile: false } })).toBe(false);
    expect(isUnchangedAttachment({ recorded, observed: { ...observed, canonicalPath: '/elsewhere/a.bin' } })).toBe(false);
    // A path that keeps its name but lands on a different device — only reachable here.
    expect(isUnchangedAttachment({ recorded, observed: { ...observed, dev: 99 } })).toBe(false);
    expect(isUnchangedAttachment({ recorded, observed: { ...observed, ino: 99 } })).toBe(false);
    expect(isUnchangedAttachment({ recorded, observed: { ...observed, size: 99 } })).toBe(false);
    expect(isUnchangedAttachment({ recorded, observed: { ...observed, mtimeMs: 99 } })).toBe(false);
    expect(isUnchangedAttachment({ recorded, observed: { ...observed, ctimeMs: 99 } })).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// reserveAttachmentRecords — claim()'s synchronous reservation phase
// ---------------------------------------------------------------------------

describe('reserveAttachmentRecords', () => {
  function fakeRecord(overrides: Partial<AttachmentRecord> = {}): AttachmentRecord {
    return {
      id: 'attachment:a',
      filePath: '/uploads/batch-aaaaaaaa/a.bin',
      name: 'a.bin',
      kind: 'file',
      size: 3,
      batchId: 'batch-aaaaaaaa',
      batchDirectory: '/uploads/batch-aaaaaaaa',
      dev: 1,
      ino: 1,
      mtimeMs: 0,
      ctimeMs: 0,
      createdAt: Date.now(),
      ...overrides,
    };
  }

  it('reserves every requested record for runId, in request order', () => {
    const a = fakeRecord({ id: 'attachment:a' });
    const b = fakeRecord({ id: 'attachment:b', filePath: '/uploads/batch-aaaaaaaa/b.bin' });
    const records = new Map([[a.id, a], [b.id, b]]);

    const claimed = reserveAttachmentRecords({ attachments: [{ path: a.id, name: 'x', kind: 'file' }, { path: b.id, name: 'y', kind: 'file' }], records, runId: 'run-1', maxAttachments: 10 }
    );

    expect(claimed).toEqual([a, b]);
    expect(a.claimedRunId).toBe('run-1');
    expect(b.claimedRunId).toBe('run-1');
  });

  it('rejects more attachments than maxAttachments, reserving none of them', () => {
    const a = fakeRecord();
    const records = new Map([[a.id, a]]);

    expect(() => reserveAttachmentRecords({ attachments: [{ path: a.id, name: 'x', kind: 'file' }], records, runId: 'run-1', maxAttachments: 0 }
    )).toThrow('Too many attachments');
    expect(a.claimedRunId).toBeUndefined();
  });

  it('rejects the same capability id requested twice, reserving none of it', () => {
    const a = fakeRecord();
    const records = new Map([[a.id, a]]);

    expect(() => reserveAttachmentRecords({ attachments: [{ path: a.id, name: 'x', kind: 'file' }, { path: a.id, name: 'x', kind: 'file' }], records, runId: 'run-1', maxAttachments: 10 }
    )).toThrow('Duplicate attachment');
    expect(a.claimedRunId).toBeUndefined();
  });

  it('rejects an unknown capability id', () => {
    const records = new Map<string, AttachmentRecord>();

    expect(() => reserveAttachmentRecords({ attachments: [{ path: 'attachment:ghost', name: 'x', kind: 'file' }], records, runId: 'run-1', maxAttachments: 10 }
    )).toThrow('unknown or already claimed');
  });

  it('rejects a record another run already claimed', () => {
    const a = fakeRecord({ claimedRunId: 'run-other' });
    const records = new Map([[a.id, a]]);

    expect(() => reserveAttachmentRecords({ attachments: [{ path: a.id, name: 'x', kind: 'file' }], records, runId: 'run-1', maxAttachments: 10 }
    )).toThrow('unknown or already claimed');
    expect(a.claimedRunId).toBe('run-other'); // untouched — never reserved for run-1
  });

  it('releases every record it reserved this call once a later one fails', () => {
    const a = fakeRecord({ id: 'attachment:a' });
    const b = fakeRecord({ id: 'attachment:b', filePath: '/uploads/batch-aaaaaaaa/b.bin' });
    const records = new Map([[a.id, a], [b.id, b]]);

    expect(() => reserveAttachmentRecords({
      attachments: [
        { path: a.id, name: 'x', kind: 'file' },
        { path: 'attachment:ghost', name: 'y', kind: 'file' },
      ], records, runId: 'run-1', maxAttachments: 10
    }
    )).toThrow('unknown or already claimed');

    // `a` was reserved on the way to the failing `ghost` lookup, then released by the rollback.
    expect(a.claimedRunId).toBeUndefined();
    expect(b.claimedRunId).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// verifyClaimedAttachments — claim()'s filesystem re-verification phase
// ---------------------------------------------------------------------------

describe('verifyClaimedAttachments', () => {
  async function recordForFile(
    filePath: string,
    batchDirectory: string,
    overrides: Partial<AttachmentRecord> = {},
  ): Promise<AttachmentRecord> {
    // Canonicalized, the same way `register()` records it: on some platforms (macOS's `/var` ->
    // `/private/var` symlink) the raw tmpdir path and its realpath differ, and `isUnchangedAttachment`
    // compares against the *canonical* path.
    const canonicalPath = await realpath(filePath);
    const info = await lstat(canonicalPath);
    return {
      id: 'attachment:fixture',
      filePath: canonicalPath,
      name: 'fixture.txt',
      kind: 'file',
      size: info.size,
      batchId: 'batch-fixture0',
      batchDirectory,
      dev: info.dev,
      ino: info.ino,
      mtimeMs: info.mtimeMs,
      ctimeMs: info.ctimeMs,
      createdAt: Date.now(),
      ...overrides,
    };
  }

  it('returns the shared batch directory when every claimed record still matches its file', async () => {
    const root = await tempDirectory();
    const filePathA = resolve(root, 'a.txt');
    const filePathB = resolve(root, 'b.txt');
    await writeFile(filePathA, 'aaa', { mode: 0o600 });
    await writeFile(filePathB, 'bbbb', { mode: 0o600 });
    const recordA = await recordForFile(filePathA, root, { id: 'attachment:a' });
    const recordB = await recordForFile(filePathB, root, { id: 'attachment:b' });

    await expect(verifyClaimedAttachments({ claimed: [recordA, recordB] })).resolves.toBe(root);
  });

  it('returns an empty string for an empty claim (a direct caller only — claim() never passes one in)', async () => {
    await expect(verifyClaimedAttachments({ claimed: [] })).resolves.toBe('');
  });

  it('rejects a record whose file grew since registration', async () => {
    const root = await tempDirectory();
    const filePath = resolve(root, 'a.txt');
    await writeFile(filePath, 'aaa', { mode: 0o600 });
    const record = await recordForFile(filePath, root);
    await appendFile(filePath, 'more');

    await expect(verifyClaimedAttachments({ claimed: [record] })).rejects.toThrow('changed after upload');
  });

  it('rejects a record retargeted to a symlink after registration', async () => {
    const root = await tempDirectory();
    const filePath = resolve(root, 'a.txt');
    const elsewhere = resolve(root, 'elsewhere.txt');
    await writeFile(filePath, 'aaa', { mode: 0o600 });
    const record = await recordForFile(filePath, root);
    await writeFile(elsewhere, 'aaa', { mode: 0o600 });
    await rm(filePath);
    await symlink(elsewhere, filePath);

    await expect(verifyClaimedAttachments({ claimed: [record] })).rejects.toThrow('changed after upload');
  });

  it('rejects records spanning two batch directories', async () => {
    const rootA = await tempDirectory();
    const rootB = await tempDirectory();
    const filePathA = resolve(rootA, 'a.txt');
    const filePathB = resolve(rootB, 'b.txt');
    await writeFile(filePathA, 'aaa', { mode: 0o600 });
    await writeFile(filePathB, 'bbb', { mode: 0o600 });
    const recordA = await recordForFile(filePathA, rootA, { id: 'attachment:a' });
    const recordB = await recordForFile(filePathB, rootB, { id: 'attachment:b' });

    await expect(verifyClaimedAttachments({ claimed: [recordA, recordB] }))
      .rejects.toThrow('must belong to one batch');
  });
});

// ---------------------------------------------------------------------------
// writeBoundedAttachmentBody
// ---------------------------------------------------------------------------

describe('writeBoundedAttachmentBody', () => {
  it('streams Buffer and string chunks to a private file and returns the leading signature', async () => {
    const directory = await tempDirectory();
    const filePath = resolve(directory, 'valid.bin');
    async function* body(): AsyncGenerator<unknown> {
      yield Buffer.from('ab');
      yield 'cd';
    }

    await expect(writeBoundedAttachmentBody({ request: body(), filePath, maxBytes: 4 }))
      .resolves.toEqual({ size: 4, signature: Buffer.from('abcd') });
    expect(await readFile(filePath, 'utf8')).toBe('abcd');
    expect((await stat(filePath)).mode & 0o777).toBe(0o600);
  });

  it('stops collecting signature bytes once the cap is buffered', async () => {
    // The cap (`SIGNATURE_BYTES` in attachments.ts) is 80 as of the AVIF fix — wide enough for
    // `hasAvifSignature`'s full compatible-brand scan, up from the 12 bytes WEBP alone needed.
    // Built rather than hardcoded so this test does not need updating again if that bound moves.
    const directory = await tempDirectory();
    const filePath = resolve(directory, 'long.bin');
    const leading = 'RIFF0000WEBP'.repeat(7).slice(0, 80);
    const trailing = 'trailing payload that must not be buffered';
    async function* body(): AsyncGenerator<unknown> {
      // Deliberately split across several chunks, and longer than the cap: the signature must be
      // exactly the first `leading.length` bytes and nothing more, however the stream is framed.
      yield Buffer.from(leading.slice(0, 8));
      yield Buffer.from(leading.slice(8));
      yield Buffer.from(trailing);
    }

    const result = await writeBoundedAttachmentBody({ request: body(), filePath, maxBytes: 1024 });
    expect(Buffer.from(result.signature).toString()).toBe(leading);
    expect(result.size).toBe(leading.length + trailing.length);
  });

  it('removes the partial file when the byte cap trips mid-stream', async () => {
    const directory = await tempDirectory();
    const filePath = resolve(directory, 'oversized.bin');
    async function* body(): AsyncGenerator<unknown> {
      yield Buffer.from('12345');
    }

    await expect(writeBoundedAttachmentBody({ request: body(), filePath, maxBytes: 4 }))
      .rejects.toThrow('Each attachment must be 4 bytes or smaller');
    await expect(stat(filePath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('reports the cap in megabytes when it is a whole number of them', async () => {
    const directory = await tempDirectory();
    async function* body(): AsyncGenerator<unknown> {
      yield Buffer.alloc(1024 * 1024 + 1);
    }

    await expect(writeBoundedAttachmentBody({ request: body(), filePath: resolve(directory, 'mb.bin'), maxBytes: 1024 * 1024 })).rejects.toThrow('Each attachment must be 1 MB or smaller');
  });

  it('propagates a post-stream failure after the handle is already closed', async () => {
    const directory = await tempDirectory();
    const filePath = resolve(directory, 'vanishes.bin');
    // Deletes the file it just wrote, so the `chmod` after a *successful* close fails. This is the
    // one error path reached with the handle already closed, and it must still clean up and rethrow.
    async function* body(): AsyncGenerator<unknown> {
      yield Buffer.from('gone');
      await rm(filePath, { force: true });
    }

    await expect(writeBoundedAttachmentBody({ request: body(), filePath, maxBytes: 64 }))
      .rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('refuses to overwrite an existing file at the target path', async () => {
    const directory = await tempDirectory();
    const filePath = resolve(directory, 'taken.bin');
    await writeFile(filePath, 'original');
    async function* body(): AsyncGenerator<unknown> {
      yield Buffer.from('replacement');
    }

    await expect(writeBoundedAttachmentBody({ request: body(), filePath, maxBytes: 64 }))
      .rejects.toMatchObject({ code: 'EEXIST' });
    expect(await readFile(filePath, 'utf8')).toBe('original');
  });
});

// ---------------------------------------------------------------------------
// createDiskAttachmentStore
// ---------------------------------------------------------------------------

describe('createDiskAttachmentStore', () => {
  it('returns opaque capabilities and replaces forged renderer metadata on a one-time claim', async () => {
    const { root, store } = await diskStore();
    const batchDirectory = await store.createBatchDirectory({ batchId: 'batch-0001' });
    const filePath = resolve(batchDirectory, 'image.png');
    await writeFile(filePath, PNG.subarray(0, 4), { mode: 0o600 });
    const attachment = await store.register({
      input: {
        batchId: 'batch-0001',
        path: filePath,
        name: 'image.png',
        kind: 'image',
        size: 4,
      }
    });

    expect(attachment.path).toMatch(/^attachment:[a-f0-9-]{36}$/u);
    expect(attachment.path).not.toContain(root);
    expect((await stat(root)).mode & 0o777).toBe(0o700);
    expect((await stat(batchDirectory)).mode & 0o777).toBe(0o700);
    expect((await stat(filePath)).mode & 0o777).toBe(0o600);

    const claim = await store.claim({ attachments: [{ ...attachment, name: 'forged.txt', kind: 'file', size: 999 }], runId: 'run-1' }
    );
    expect(claim).toEqual({
      attachments: [{ path: filePath, name: 'image.png', kind: 'image', size: 4 }],
      batchDirectory,
    });
    await expect(store.claim({ attachments: [attachment], runId: 'run-2' })).rejects.toThrow('unknown or already claimed');
    await store.cleanupRun({ runId: 'run-1' });
    await expect(stat(filePath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('empties an upload directory it inherits, because those files cannot be authenticated', async () => {
    const root = await tempDirectory();
    const orphanFile = resolve(root, 'orphan.bin');
    const orphanDirectory = resolve(root, 'batch-orphaned');
    await writeFile(orphanFile, 'left by a previous process');
    await mkdir(orphanDirectory);
    await writeFile(resolve(orphanDirectory, 'inside.bin'), 'also orphaned');

    const store = await createDiskAttachmentStore({ uploadDirectory: root });
    cleanups.push(() => store.dispose());

    await expect(stat(orphanFile)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(stat(orphanDirectory)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('returns an empty claim without a batch directory when nothing was attached', async () => {
    const { store } = await diskStore();
    await expect(store.claim({ attachments: [], runId: 'run-empty' })).resolves.toEqual({ attachments: [] });
  });

  it('rejects a batch id that is not of the accepted shape', async () => {
    const { store } = await diskStore();
    for (const batchId of ['', 'short', '../escape', 'has/slash', 'has.dot', 'x'.repeat(81)]) {
      await expect(store.createBatchDirectory({ batchId }))
        .rejects.toThrow(new AttachmentRejectedError({ reason: 'invalid-batch', message: 'Invalid attachment batch' }));
    }
    await expect(store.createBatchDirectory({ batchId: 'valid-batch-id' })).resolves.toContain('valid-batch-id');
  });

  it('rejects a file outside its batch directory, and one merely nested inside it', async () => {
    const { root, store } = await diskStore();
    const batchDirectory = await store.createBatchDirectory({ batchId: 'batch-0007' });
    const outside = resolve(root, 'outside-preserved.txt');
    await writeFile(outside, 'preserve me', { mode: 0o600 });

    await expect(store.register({
      input: {
        batchId: 'batch-0007',
        path: outside,
        name: 'outside-preserved.txt',
        kind: 'file',
        size: 11,
      }
    })).rejects.toThrow('outside its batch');
    // Load-bearing, not incidental tidiness: the containment guard sits outside the `try` whose
    // `catch` unlinks the path. If it ever moved inside, this public port would become an
    // arbitrary-file-delete primitive for anything the daemon can unlink, and this assertion is
    // what fails.
    await expect(stat(outside)).resolves.toBeDefined();

    // Nested one level deeper is also refused: `extraAllowedDirs` grants exactly the batch
    // directory, so a file the agent could not reach must not be registered as if it could.
    const nestedDirectory = resolve(batchDirectory, 'nested');
    await mkdir(nestedDirectory);
    const nested = resolve(nestedDirectory, 'deep.txt');
    await writeFile(nested, 'deep', { mode: 0o600 });
    await expect(store.register({
      input: {
        batchId: 'batch-0007',
        path: nested,
        name: 'deep.txt',
        kind: 'file',
        size: 4,
      }
    })).rejects.toThrow('outside its batch');
  });

  it('refuses a traversal path whose unnormalized parent looks like the batch directory', async () => {
    const { root, store } = await diskStore();
    const batchDirectory = await store.createBatchDirectory({ batchId: 'batch-0027' });
    const sibling = resolve(root, 'sibling.txt');
    await writeFile(sibling, 'not yours', { mode: 0o600 });

    // `dirname('<batchDir>/..') === '<batchDir>'` is TRUE as raw string algebra — this is the exact
    // shape that makes parent-directory equality insufficient on its own. It is safe only because
    // `register` calls `resolve(input.path)` first, which normalizes the `..` away. If that
    // normalization is ever removed, these three cases start being accepted.
    for (const traversal of [
      `${batchDirectory}/..`,
      `${batchDirectory}/../sibling.txt`,
      `${batchDirectory}/./../sibling.txt`,
    ]) {
      await expect(store.register({
        input: {
          batchId: 'batch-0027',
          path: traversal,
          name: 'sibling.txt',
          kind: 'file',
          size: 9,
        }
      })).rejects.toThrow('outside its batch');
    }
    // And nothing outside the batch was unlinked on the way out.
    await expect(stat(sibling)).resolves.toBeDefined();
  });

  it('refuses a relative path, which cannot be inside any batch once resolved', async () => {
    const { store } = await diskStore();
    await store.createBatchDirectory({ batchId: 'batch-0028' });

    // Resolved against the process cwd, never the batch directory.
    await expect(store.register({
      input: {
        batchId: 'batch-0028',
        path: 'good.png',
        name: 'good.png',
        kind: 'file',
        size: 1,
      }
    })).rejects.toThrow('outside its batch');
  });

  it('refuses a symlink and a directory standing in for an uploaded file', async () => {
    const { root, store } = await diskStore();
    const batchDirectory = await store.createBatchDirectory({ batchId: 'batch-0008' });
    const target = resolve(root, 'secret.txt');
    await writeFile(target, 'secret');
    const link = resolve(batchDirectory, 'link.txt');
    await symlink(target, link);

    await expect(store.register({
      input: {
        batchId: 'batch-0008',
        path: link,
        name: 'link.txt',
        kind: 'file',
        size: 6,
      }
    })).rejects.toThrow('not a regular file');
    // The refused symlink is removed; its target is untouched.
    await expect(lstat(link)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(target, 'utf8')).toBe('secret');

    // Recreated: refusing the symlink above left the batch directory empty, and the store tidies an
    // empty batch away as part of that refusal.
    await store.createBatchDirectory({ batchId: 'batch-0008' });
    // A directory at the upload path also fails, and the real reason must survive: cleaning up a
    // directory with a non-recursive `rm` throws EISDIR, which must not replace the rejection.
    const directoryPath = resolve(batchDirectory, 'a-directory');
    await mkdir(directoryPath);
    await expect(store.register({
      input: {
        batchId: 'batch-0008',
        path: directoryPath,
        name: 'a-directory',
        kind: 'file',
        size: 0,
      }
    })).rejects.toThrow('not a regular file');
  });

  it('refuses a file reached through a symlinked batch directory', async () => {
    const { root, store } = await diskStore();
    const batchDirectory = await store.createBatchDirectory({ batchId: 'batch-0009' });
    const elsewhere = resolve(root, 'elsewhere');
    await mkdir(elsewhere);
    const realFile = resolve(elsewhere, 'planted.txt');
    await writeFile(realFile, 'planted', { mode: 0o600 });
    // Swap the batch directory itself for a symlink: `lstat` on the file still reports a regular
    // file, so only the canonical-path comparison catches this.
    await rmdir(batchDirectory);
    await symlink(elsewhere, batchDirectory);

    await expect(store.register({
      input: {
        batchId: 'batch-0009',
        path: resolve(batchDirectory, 'planted.txt'),
        name: 'planted.txt',
        kind: 'file',
        size: 7,
      }
    })).rejects.toThrow('not canonical');
  });

  it('records an attachment acceptance only after the run successfully claims the file', async () => {
    const recordFinished = vi.fn();
    const { store } = await diskStore({ observability: { recordFinished } });
    const { attachment, filePath } = await stage(store, 'batch-trace', 'private-name.txt', 'private contents');
    await expect(store.claim({ attachments: [{ ...attachment, path: 'unissued-reference' }], runId: 'run-refused' })).rejects.toThrow();
    expect(recordFinished).not.toHaveBeenCalled();

    await expect(store.claim({ attachments: [attachment], runId: 'run-accepted' })).resolves.toMatchObject({
      attachments: [{ path: filePath }],
    });
    expect(recordFinished.mock.calls).toEqual([[expect.objectContaining({
      kind: 'attachment', name: 'attachment.accepted', traceId: 'run-accepted',
      outcome: 'accepted', attributes: { 'attachment.count': 1 },
    })]]);
    expect(JSON.stringify(recordFinished.mock.calls)).not.toContain('private');
  });

  it('rejects a file retargeted to a symlink after registration', async () => {
    const { root, store } = await diskStore();
    const { attachment, filePath } = await stage(store, 'batch-0002', 'upload.txt', 'inside');
    const outside = resolve(root, 'outside.txt');
    await writeFile(outside, 'outside');
    await rm(filePath);
    await symlink(outside, filePath);

    await expect(store.claim({ attachments: [attachment], runId: 'run-symlink' })).rejects.toThrow('changed after upload');
    expect((await lstat(filePath)).isSymbolicLink()).toBe(true);
  });

  it('rejects a file replaced by a different file of the same size after registration', async () => {
    const { store } = await diskStore();
    const { attachment, filePath } = await stage(store, 'batch-0010', 'swap.txt', 'aaaaaa');
    const registered = await stat(filePath);
    await rm(filePath);
    await writeFile(filePath, 'bbbbbb', { mode: 0o600 });
    await utimes(filePath, registered.atime, new Date(registered.mtimeMs + 1000));

    await expect(store.claim({ attachments: [attachment], runId: 'run-swapped' })).rejects.toThrow('changed after upload');
  });

  // The exactly-once claim guarantee is what stops two runs being handed the same real path on
  // disk. `claim` checks `claimedRunId`, then awaits `lstat` + `realpath`, and only writes
  // `claimedRunId` after — so two claims that interleave at those awaits both observe "unclaimed".
  // Node's single thread does not save this: `await` is precisely where the second call gets in.
  it('fulfils only one of two concurrent claims for the same attachment', async () => {
    const { store } = await diskStore();
    const { attachment } = await stage(store, 'batch-0100', 'contended.txt', 'payload');

    const settled = await Promise.allSettled([
      store.claim({ attachments: [attachment], runId: 'run-A' }),
      store.claim({ attachments: [attachment], runId: 'run-B' }),
    ]);

    const fulfilled = settled.filter((outcome) => outcome.status === 'fulfilled');
    const rejected = settled.filter((outcome) => outcome.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(AttachmentRejectedError);
    expect((rejected[0] as PromiseRejectedResult).reason.message).toMatch(/unknown or already claimed/);
  });

  // The losing claim must not take the winner's attachment down with it: a partially-validated
  // batch that rolls back has to release exactly what it reserved and nothing else.
  it('leaves a rejected claim with nothing reserved, so a corrected retry still succeeds', async () => {
    const { store } = await diskStore();
    const { attachment: first } = await stage(store, 'batch-0101', 'one.txt', 'aaa');
    const { attachment: second } = await stage(store, 'batch-0102', 'two.txt', 'bbb');

    // Mixed batches are rejected — but only after `first` has already been walked and reserved.
    await expect(store.claim({ attachments: [first, second], runId: 'run-mixed' })).rejects.toThrow(/one batch/);

    // If the failed claim leaked a reservation, this retry would wrongly report "already claimed".
    const retried = await store.claim({ attachments: [first], runId: 'run-retry' });
    expect(retried.attachments).toHaveLength(1);
    expect(retried.attachments[0]!.name).toBe('one.txt');
  });

  it('rejects a file appended to after registration', async () => {
    const { store } = await diskStore();
    const { attachment, filePath } = await stage(store, 'batch-0011', 'grow.txt', 'short');
    // Same inode, larger — a smuggled payload growing a file the agent was already cleared to read.
    await appendFile(filePath, ' and more');

    await expect(store.claim({ attachments: [attachment], runId: 'run-grown' })).rejects.toThrow('changed after upload');
  });

  it('refuses a claim naming the same capability twice', async () => {
    const { store } = await diskStore();
    const { attachment } = await stage(store, 'batch-0012', 'once.txt', 'once');

    await expect(store.claim({ attachments: [attachment, attachment], runId: 'run-dupe' }))
      .rejects.toThrow('Duplicate attachment');
  });

  it('refuses a claim larger than one batch may hold', async () => {
    const { store } = await diskStore({ maxAttachments: 1 });
    const { attachment } = await stage(store, 'batch-0013', 'one.txt', 'one');

    await expect(store.claim({ attachments: [attachment, { ...attachment, path: 'attachment:other' }], runId: 'run-too-many' }
    )).rejects.toThrow('Too many attachments');
  });

  it('refuses a claim spanning two batches, so one granted directory stays sufficient', async () => {
    const { store } = await diskStore();
    const first = await stage(store, 'batch-0014', 'a.txt', 'a');
    const second = await stage(store, 'batch-0015', 'b.txt', 'b');

    await expect(store.claim({ attachments: [first.attachment, second.attachment], runId: 'run-mixed' }))
      .rejects.toThrow('must belong to one batch');
    // Neither was marked, so a corrected claim still works.
    await expect(store.claim({ attachments: [first.attachment], runId: 'run-retry' })).resolves.toMatchObject({
      batchDirectory: first.batchDirectory,
    });
  });

  it('serializes concurrent quota reservations and deletes the rejected file', async () => {
    const { store } = await diskStore({ maxAttachments: 1 });
    const batchDirectory = await store.createBatchDirectory({ batchId: 'batch-0003' });
    const firstPath = resolve(batchDirectory, 'first.txt');
    const secondPath = resolve(batchDirectory, 'second.txt');
    await Promise.all([
      writeFile(firstPath, 'first', { mode: 0o600 }),
      writeFile(secondPath, 'second', { mode: 0o600 }),
    ]);

    const results = await Promise.allSettled([
      store.register({ input: { batchId: 'batch-0003', path: firstPath, name: 'first.txt', kind: 'file', size: 5 } }),
      store.register({ input: { batchId: 'batch-0003', path: secondPath, name: 'second.txt', kind: 'file', size: 6 } }),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
    const remaining = await Promise.allSettled([stat(firstPath), stat(secondPath)]);
    expect(remaining.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
  });

  it('enforces the per-batch byte quota', async () => {
    const { store } = await diskStore({ maxBatchBytes: 8 });
    await stage(store, 'batch-0016', 'five.txt', 'fives');
    const batchDirectory = await store.createBatchDirectory({ batchId: 'batch-0016' });
    const overflowPath = resolve(batchDirectory, 'overflow.txt');
    await writeFile(overflowPath, 'overflow', { mode: 0o600 });

    await expect(store.register({
      input: {
        batchId: 'batch-0016',
        path: overflowPath,
        name: 'overflow.txt',
        kind: 'file',
        size: 8,
      }
    })).rejects.toThrow('must total 8 bytes or less');
    await expect(stat(overflowPath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('enforces the store-wide file-count and byte quotas independently', async () => {
    const byCount = await diskStore({ maxStoredAttachments: 1 });
    await stage(byCount.store, 'batch-0004', 'one.txt', 'one');
    const twoDirectory = await byCount.store.createBatchDirectory({ batchId: 'batch-0005' });
    const twoPath = resolve(twoDirectory, 'two.txt');
    await writeFile(twoPath, 'two', { mode: 0o600 });
    await expect(byCount.store.register({
      input: {
        batchId: 'batch-0005',
        path: twoPath,
        name: 'two.txt',
        kind: 'file',
        size: 3,
      }
    })).rejects.toThrow('storage is full');
    await expect(stat(twoPath)).rejects.toMatchObject({ code: 'ENOENT' });

    // Same refusal by total bytes rather than by file count, with the count limit far away.
    const byBytes = await diskStore({ maxStoredBytes: 4 });
    await stage(byBytes.store, 'batch-0017', 'tiny.txt', 'abc');
    const nextDirectory = await byBytes.store.createBatchDirectory({ batchId: 'batch-0018' });
    const nextPath = resolve(nextDirectory, 'next.txt');
    await writeFile(nextPath, 'def', { mode: 0o600 });
    await expect(byBytes.store.register({
      input: {
        batchId: 'batch-0018',
        path: nextPath,
        name: 'next.txt',
        kind: 'file',
        size: 3,
      }
    })).rejects.toThrow('storage is full');
  });

  // `resolveForRun` — the read-side lookup a chat-attachment-promotion tool needs: unlike `claim()`,
  // it must work for an attachment that is already claimed by the SAME run (so a same-turn
  // attach-then-promote works), by the real path a run was already told (so a caller that only has
  // that, per `image-prompt-delivery.ts`'s path-only prompt narration, can still use it), and it must
  // refuse a different run's claim rather than silently handing back someone else's file.
  describe('resolveForRun', () => {
    it('resolves the exact site-staged path to the original verified bytes for the claiming run', async () => {
      const { store } = await diskStore();
      const site = await tempDirectory();
      const { attachment, filePath } = await stage(store, 'batch-rfr-staged', 'a.txt', 'original');
      const claim = await store.claim({ attachments: [attachment], runId: 'run-A' });
      const staged = await stageAttachmentClaim({ claim, filesystemRoot: site, deps: { copyFile } });
      cleanups.push(staged.cleanup);
      const ref = staged.claim.attachments[0]!.path;

      expect(ref).not.toBe(filePath);
      await writeFile(ref, 'changed staged copy');
      await expect(store.resolveForRun({ ref, runId: 'run-A' })).resolves.toEqual({
        path: filePath, name: 'a.txt', kind: 'file', size: 8,
      });
      await expect(readFile(filePath, 'utf8')).resolves.toBe('original');
      await expect(store.resolveForRun({ ref, runId: 'run-B' })).rejects.toMatchObject({
        reason: 'attachment-unknown-or-claimed',
      });
      await expect(store.resolveForRun({ ref: `${staged.claim.batchDirectory}/../a.txt`, runId: 'run-A' }))
        .resolves.toBeUndefined();
      await expect(store.resolveForRun({ ref: resolve(site, 'a.txt'), runId: 'run-A' })).resolves.toBeUndefined();

      await staged.cleanup();
      await expect(store.resolveForRun({ ref, runId: 'run-A' })).resolves.toBeUndefined();
      await expect(store.resolveForRun({ ref: attachment.path, runId: 'run-A' })).resolves.toMatchObject({ path: filePath });
    });

    it('rechecks original integrity and forgets staged aliases when the run is cleaned up', async () => {
      const { store } = await diskStore();
      const { attachment, filePath } = await stage(store, 'batch-rfr-staged-2', 'b.txt', 'original');
      const claim = await store.claim({ attachments: [attachment], runId: 'run-A' });
      const staged = await stageAttachmentClaim({ claim, filesystemRoot: await tempDirectory(), deps: { copyFile } });
      cleanups.push(staged.cleanup);
      const ref = staged.claim.attachments[0]!.path;

      await expect(store.resolveForRun({ ref, runId: 'run-A' })).resolves.toMatchObject({ path: filePath });
      await appendFile(filePath, 'changed');
      await expect(store.resolveForRun({ ref, runId: 'run-A' })).rejects.toMatchObject({ reason: 'attachment-integrity' });
      await store.cleanupRun({ runId: 'run-A' });
      await expect(store.resolveForRun({ ref, runId: 'run-A' })).resolves.toBeUndefined();
    });

    it('does not resolve a staged path in another store with the same run and filename', async () => {
      const first = await diskStore();
      const second = await diskStore();
      const firstUpload = await stage(first.store, 'batch-rfr-isolation', 'same.txt', 'first');
      const secondUpload = await stage(second.store, 'batch-rfr-isolation', 'same.txt', 'second');
      const claim = await first.store.claim({ attachments: [firstUpload.attachment], runId: 'run-A' });
      await second.store.claim({ attachments: [secondUpload.attachment], runId: 'run-A' });
      const staged = await stageAttachmentClaim({ claim, filesystemRoot: await tempDirectory(), deps: { copyFile } });
      cleanups.push(staged.cleanup);
      const ref = staged.claim.attachments[0]!.path;

      await expect(first.store.resolveForRun({ ref, runId: 'run-A' })).resolves.toMatchObject({ path: firstUpload.filePath });
      await expect(second.store.resolveForRun({ ref, runId: 'run-A' })).resolves.toBeUndefined();
    });

    it('claims an unclaimed attachment for the given run, by its opaque id', async () => {
      const { store } = await diskStore();
      const { attachment, filePath } = await stage(store, 'batch-rfr-01', 'a.txt', 'contents');

      const resolved = await store.resolveForRun({ ref: attachment.path, runId: 'run-A' });

      expect(resolved).toEqual({ path: filePath, name: 'a.txt', kind: 'file', size: 8 });
    });

    it('also resolves by the real absolute path, not only the opaque id', async () => {
      const { store } = await diskStore();
      const { attachment, filePath } = await stage(store, 'batch-rfr-02', 'b.txt', 'more contents');

      const resolved = await store.resolveForRun({ ref: filePath, runId: 'run-A' });

      expect(resolved).toEqual({ path: filePath, name: 'b.txt', kind: 'file', size: 13 });
    });

    it('is idempotent for the SAME run: a second lookup after the first still succeeds', async () => {
      const { store } = await diskStore();
      const { attachment } = await stage(store, 'batch-rfr-03', 'c.txt', 'x');

      const first = await store.resolveForRun({ ref: attachment.path, runId: 'run-A' });
      const second = await store.resolveForRun({ ref: attachment.path, runId: 'run-A' });

      expect(first).toEqual(second);
    });

    it('refuses a lookup from a DIFFERENT run once the attachment is claimed', async () => {
      const { store } = await diskStore();
      const { attachment } = await stage(store, 'batch-rfr-04', 'd.txt', 'x');
      await store.resolveForRun({ ref: attachment.path, runId: 'run-A' });

      await expect(store.resolveForRun({ ref: attachment.path, runId: 'run-B' })).rejects.toThrow(/unknown or already claimed/);
    });

    it('refuses a lookup from a different run even when a normal claim() made the reservation', async () => {
      const { store } = await diskStore();
      const { attachment } = await stage(store, 'batch-rfr-05', 'e.txt', 'x');
      await store.claim({ attachments: [attachment], runId: 'run-A' });

      await expect(store.resolveForRun({ ref: attachment.path, runId: 'run-B' })).rejects.toThrow(/unknown or already claimed/);
    });

    it('returns undefined for a ref this store has never heard of', async () => {
      const { store } = await diskStore();

      await expect(store.resolveForRun({ ref: 'attachment:does-not-exist', runId: 'run-A' })).resolves.toBeUndefined();
    });

    it('rejects a file changed after registration, the same integrity check claim() applies', async () => {
      const { store } = await diskStore();
      const { attachment, filePath } = await stage(store, 'batch-rfr-06', 'grow.txt', 'short');
      await appendFile(filePath, ' and more');

      await expect(store.resolveForRun({ ref: attachment.path, runId: 'run-A' })).rejects.toThrow('changed after upload');
    });
  });

  // `listPendingForOwner` — the discovery counterpart `resolveForRun` cannot cover: a caller with NO
  // ref at all (an attachment from an earlier turn, never named in this run's prompt). This is the
  // one method on the port that widens the capability-bearer trust model (see this file's own doc),
  // so its tests are about the scoping being real, not merely present.
  describe('listPendingForOwner', () => {
    it('returns an unclaimed attachment registered with the matching ownerId', async () => {
      const { store } = await diskStore();
      await stage(store, 'batch-lpo-01', 'a.txt', 'hello', 'owner-A');

      const pending = await store.listPendingForOwner({ ownerId: 'owner-A' });

      expect(pending).toEqual([
        expect.objectContaining({ name: 'a.txt', kind: 'file', size: 5 }),
      ]);
      expect(pending[0]?.ref).toMatch(/^attachment:/);
    });

    it('never returns another owner\'s attachment', async () => {
      const { store } = await diskStore();
      await stage(store, 'batch-lpo-02', 'mine.txt', 'x', 'owner-A');
      await stage(store, 'batch-lpo-03', 'theirs.txt', 'x', 'owner-B');

      const pending = await store.listPendingForOwner({ ownerId: 'owner-A' });

      expect(pending.map((a) => a.name)).toEqual(['mine.txt']);
    });

    it('never returns an ownerless attachment, for ANY ownerId — an absent ownerId is not a wildcard', async () => {
      const { store } = await diskStore();
      await stage(store, 'batch-lpo-04', 'no-owner.txt', 'x'); // no ownerId argument at all

      const pending = await store.listPendingForOwner({ ownerId: 'owner-A' });

      expect(pending).toEqual([]);
    });

    it('excludes an attachment once it is claimed, even by the same owner', async () => {
      const { store } = await diskStore();
      const { attachment } = await stage(store, 'batch-lpo-05', 'claimed.txt', 'x', 'owner-A');
      await store.claim({ attachments: [attachment], runId: 'run-1' });

      const pending = await store.listPendingForOwner({ ownerId: 'owner-A' });

      expect(pending).toEqual([]);
    });

    it('includes image, video and generic-file claims only for their run and owner without changing claims', async () => {
      const { store } = await diskStore();
      const video = await stage(store, 'batch-lpo-current', 'clip.webm', Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), 'owner-A');
      const file = await stage(store, 'batch-lpo-current', 'notes.txt', 'notes', 'owner-A');
      // Mirror the upload route's signature sniff for an image in the same composer batch.
      const imageDirectory = await store.createBatchDirectory({ batchId: 'batch-lpo-current' });
      const imagePath = resolve(imageDirectory, 'sniffed.png');
      const imageBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
      await writeFile(imagePath, imageBytes);
      const sniffedImage = await store.register({ input: {
        batchId: 'batch-lpo-current', path: imagePath, name: 'sniffed.png',
        kind: detectAttachmentKind({ body: imageBytes }), size: imageBytes.length, ownerId: 'owner-A',
      } });
      const foreignRun = await stage(store, 'batch-lpo-other-run', 'foreign-run.txt', 'foreign', 'owner-A');
      const foreignOwner = await stage(store, 'batch-lpo-other-owner', 'foreign-owner.txt', 'foreign', 'owner-B');
      const ownerless = await stage(store, 'batch-lpo-ownerless', 'ownerless.txt', 'private');
      const pending = await stage(store, 'batch-lpo-pending', 'pending.txt', 'waiting', 'owner-A');
      const beforeClaim = await store.listPendingForOwner({ ownerId: 'owner-A' });
      const mine = [video.attachment, file.attachment, sniffedImage];
      expect(mine.map(attachment => attachment.kind)).toEqual(['file', 'file', 'image']);
      await store.claim({ attachments: mine, runId: 'current-run' });
      await store.claim({ attachments: [foreignRun.attachment], runId: 'foreign-run' });
      await store.claim({ attachments: [foreignOwner.attachment], runId: 'current-run' });
      await store.claim({ attachments: [ownerless.attachment], runId: 'current-run' });

      const visibleRefs = new Set([...mine.map(attachment => attachment.path), pending.attachment.path]);
      expect(await store.listPendingForOwner({ ownerId: 'owner-A' }, { runId: 'current-run' })).toEqual(
        beforeClaim.filter(attachment => visibleRefs.has(attachment.ref)),
      );
      expect((await store.listPendingForOwner({ ownerId: 'owner-A' })).map(attachment => attachment.ref)).toEqual([pending.attachment.path]);
      expect((await store.listPendingForOwner({ ownerId: 'owner-A' }, {})).map(attachment => attachment.ref)).toEqual([pending.attachment.path]);
      expect((await store.listPendingForOwner({ ownerId: 'owner-A' }, { runId: 'wrong-run' })).map(attachment => attachment.ref)).toEqual([pending.attachment.path]);
      expect(await store.listPendingForOwner({ ownerId: 'nobody' }, { runId: 'current-run' })).toEqual([]);
      for (const attachment of mine) {
        const resolved = await store.resolveForRun({ ref: attachment.path, runId: 'current-run' });
        expect(resolved?.name).toEqual(attachment.name);
        await expect(store.resolveForRun({ ref: attachment.path, runId: 'wrong-run' })).rejects.toMatchObject({ reason: 'attachment-unknown-or-claimed' });
      }
      // A listing with runId must not reserve still-unclaimed uploads.
      expect((await store.claim({ attachments: [pending.attachment], runId: 'later-run' })).attachments.map(attachment => attachment.name)).toEqual(['pending.txt']);
    });

    it('orders results oldest-first by createdAt, not merely by insertion order', async () => {
      const { store } = await diskStore();
      const now = vi.spyOn(Date, 'now');
      // Registered FIRST but stamped with the LATER time — if the result still puts it after
      // `older.txt`, that proves the sort reads `createdAt`, not just `Map` insertion order.
      now.mockReturnValueOnce(2_000);
      await stage(store, 'batch-lpo-06', 'newer.txt', 'x', 'owner-A');
      now.mockReturnValueOnce(1_000);
      await stage(store, 'batch-lpo-07', 'older.txt', 'x', 'owner-A');
      now.mockRestore();

      const pending = await store.listPendingForOwner({ ownerId: 'owner-A' });

      expect(pending.map((a) => a.name)).toEqual(['older.txt', 'newer.txt']);
    });

    it('returns an empty list for an owner with no pending attachments at all', async () => {
      const { store } = await diskStore();

      await expect(store.listPendingForOwner({ ownerId: 'nobody' })).resolves.toEqual([]);
    });
  });

  it('prunes expired unclaimed uploads and leaves claimed ones alone', async () => {
    const { store } = await diskStore({ retentionMs: 0 });
    const unclaimed = await stage(store, 'batch-0006', 'old.txt', 'old');
    const claimed = await stage(store, 'batch-0019', 'kept.txt', 'kept');
    await store.claim({ attachments: [claimed.attachment], runId: 'run-keeps' });

    await store.pruneExpired({}, { now: Date.now() + 1 });
    await expect(stat(unclaimed.filePath)).rejects.toMatchObject({ code: 'ENOENT' });
    // A run is still using this one; retention must not race the run.
    await expect(stat(claimed.filePath)).resolves.toBeDefined();
  });

  it('keeps an unclaimed upload that has not yet reached its retention window', async () => {
    const { store } = await diskStore({ retentionMs: 60_000 });
    const { filePath } = await stage(store, 'batch-0020', 'fresh.txt', 'fresh');

    await store.pruneExpired({});
    await expect(stat(filePath)).resolves.toBeDefined();
  });

  it('deletes only the named unclaimed uploads, never a claimed one', async () => {
    const { store } = await diskStore();
    const first = await stage(store, 'batch-0021', 'a.txt', 'a');
    const batchDirectory = await store.createBatchDirectory({ batchId: 'batch-0021' });
    const secondPath = resolve(batchDirectory, 'b.txt');
    await writeFile(secondPath, 'b', { mode: 0o600 });
    const second = await store.register({
      input: {
        batchId: 'batch-0021',
        path: secondPath,
        name: 'b.txt',
        kind: 'file',
        size: 1,
      }
    });
    await store.claim({ attachments: [second], runId: 'run-holds' });

    await store.deleteUnclaimed({
      batchId: 'batch-0021', paths: [
        first.attachment.path,
        second.path,
        'attachment:never-registered',
        // A capability from another batch must not be deletable through this batch.
        first.attachment.path,
      ]
    });
    await expect(stat(first.filePath)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(stat(secondPath)).resolves.toBeDefined();
  });

  it('reports zero deletions without an owner for an owned upload', async () => {
    const { store } = await diskStore();
    const batchId = 'batch-owned-cleanup';
    const { attachment, filePath } = await stage(store, batchId, 'owned.txt', 'owned', 'owner');
    const paths = [attachment.path];
    await expect(store.deleteUnclaimed({ batchId, paths })).resolves.toBe(0);
    await expect(stat(filePath)).resolves.toBeDefined();
    await expect(store.deleteUnclaimed({ batchId, paths, ownerId: 'owner' })).resolves.toBe(1);
  });

  it('ignores a capability id belonging to a different batch', async () => {
    const { store } = await diskStore();
    const other = await stage(store, 'batch-0022', 'other.txt', 'other');
    await store.createBatchDirectory({ batchId: 'batch-0023' });

    await store.deleteUnclaimed({ batchId: 'batch-0023', paths: [other.attachment.path] });
    await expect(stat(other.filePath)).resolves.toBeDefined();
  });

  it('cleans up nothing for a run that claimed nothing', async () => {
    const { store } = await diskStore();
    const { filePath } = await stage(store, 'batch-0024', 'kept.txt', 'kept');

    await store.cleanupRun({ runId: 'run-that-never-claimed' });
    await expect(stat(filePath)).resolves.toBeDefined();
  });

  it('deletes every tracked upload on dispose', async () => {
    const { store } = await diskStore();
    const first = await stage(store, 'batch-0025', 'a.txt', 'a');
    const second = await stage(store, 'batch-0026', 'b.txt', 'b');
    await store.claim({ attachments: [second.attachment], runId: 'run-disposed' });

    await store.dispose();
    await expect(stat(first.filePath)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(stat(second.filePath)).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

// ---------------------------------------------------------------------------
// registerAttachmentRoutes — real express app, real fetch
// ---------------------------------------------------------------------------

describe('POST /api/attachments', () => {
  it('stores a file with only the four-byte PNG prefix as a file, even with an image MIME type', async () => {
    const { url } = await harness();
    const response = await upload(url, {
      batch: 'batch-invalid-png', name: 'forged.png',
      body: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]), contentType: 'image/png',
    });
    expect(response.status).toBe(201);
    const body = await response.json() as { attachment: StoredAttachment };
    expect(body.attachment).toEqual({
      path: expect.stringMatching(/^attachment:[a-f0-9-]{36}$/u), name: 'forged.png', kind: 'file', size: 8,
    });
  });

  it('stores an upload and returns its opaque capability with server-derived metadata', async () => {
    const { url } = await harness();

    const response = await upload(url, {
      batch: 'batch-upload-1',
      name: '../../evil name?.png',
      body: PNG,
      // A renderer-supplied MIME saying "text" must not decide the kind — the bytes do.
      contentType: 'text/plain',
    });

    expect(response.status).toBe(201);
    const body = await response.json() as { attachment: StoredAttachment };
    expect(body.attachment).toEqual({
      path: expect.stringMatching(/^attachment:[a-f0-9-]{36}$/u),
      name: 'evil name_.png',
      kind: 'image',
      size: PNG.byteLength,
    });
  });

  it('rejects a zero-byte upload', async () => {
    const { url } = await harness();

    const response = await upload(url, { batch: 'batch-upload-2', name: 'empty.txt', body: '' });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { message: 'Attachment is empty' } });
  });

  it('rejects an unusable batch id with 400 and no internal-error report', async () => {
    const { url, recordIncident } = await harness();

    const response = await upload(url, { batch: 'bad', name: 'a.txt' });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { message: 'Invalid attachment batch' } });
    expect(recordIncident).not.toHaveBeenCalled();
  });

  it('rejects an upload past the per-request byte cap with 413 and its real message', async () => {
    const { url } = await harness({ maxAttachmentBytes: 4 });

    const response = await upload(url, {
      batch: 'batch-upload-3',
      name: 'big.bin',
      body: 'far too many bytes',
    });

    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({
      error: { code: 'PAYLOAD_TOO_LARGE', message: 'Each attachment must be 4 bytes or smaller' },
    });
  });

  it('lets maxAttachmentBytesFor raise the streaming cap for one file name while every other name keeps maxAttachmentBytes', async () => {
    const { url } = await harness({ maxAttachmentBytes: 4, maxAttachmentBytesFor: ({ name }: { name: string }) => (name.endsWith('.mp4') ? 20 : 4) });

    const video = await upload(url, { batch: 'batch-upload-for-1', name: 'clip.mp4', body: 'ten bytes!' });
    const other = await upload(url, { batch: 'batch-upload-for-2', name: 'big.bin', body: 'ten bytes!' });

    expect(video.status).toBe(201);
    expect(other.status).toBe(413);
    expect(await other.json()).toMatchObject({ error: { message: 'Each attachment must be 4 bytes or smaller' } });
  });

  it('rejects an upload past a store quota with 413 and its real message', async () => {
    const { store } = await diskStore({ maxAttachments: 1 });
    const { url } = await harness({ store });
    await upload(url, { batch: 'batch-upload-4', name: 'first.txt' });

    const response = await upload(url, { batch: 'batch-upload-4', name: 'second.txt' });

    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({
      error: { message: 'You can attach at most 1 files to one message' },
    });
  });

  it('rate-limits beyond maxConcurrentUploads without touching the store', async () => {
    // A store whose `pruneExpired` blocks until released holds the first upload in flight, so the
    // second genuinely overlaps it rather than relying on timing.
    let releaseFirst: () => void = () => undefined;
    const firstInFlight = new Promise<void>((resolve_) => {
      releaseFirst = resolve_;
    });
    let seen = 0;
    const { store: real } = await diskStore();
    const store: AttachmentStore = {
      ...real,
      pruneExpired: async () => {
        seen += 1;
        if (seen === 1) await firstInFlight;
      },
    };
    const { url } = await harness({ store, maxConcurrentUploads: 1 });

    const first = upload(url, { batch: 'batch-upload-5', name: 'slow.txt' });
    // Give the first request time to be accepted and reach the blocked `pruneExpired`.
    await vi.waitFor(() => expect(seen).toBe(1));
    const limited = await upload(url, { batch: 'batch-upload-5', name: 'rejected.txt' });

    expect(limited.status).toBe(429);
    expect(await limited.json()).toMatchObject({
      error: { code: 'RATE_LIMITED', message: 'Too many attachment uploads are in progress' },
    });
    // The limiter answered without ever consulting the store.
    expect(seen).toBe(1);
    releaseFirst();
    expect((await first).status).toBe(201);

    // The slot is released once the first upload finishes, so the next request is served.
    const afterRelease = await upload(url, { batch: 'batch-upload-5', name: 'later.txt' });
    expect(afterRelease.status).toBe(201);
  });

  it('redacts an unexpected store failure behind a correlation id', async () => {
    const { store: real } = await diskStore();
    const onInternalError = vi.fn();
    const store: AttachmentStore = {
      ...real,
      register: async () => {
        throw new Error('ENOENT: /Users/someone/secret/uploads/batch/file.bin');
      },
    };
    const { url } = await harness({ store, recordIncident: onInternalError });

    const response = await upload(url, { batch: 'batch-upload-6', name: 'a.txt' });

    expect(response.status).toBe(500);
    const body = await response.json() as { error: { message: string; requestId?: string } };
    expect(body.error.message).toBe('The file could not be attached. Try again; if it keeps failing, copy the request ID and report this problem.');
    expect(body.error.message).not.toContain('secret');
    expect(onInternalError).toHaveBeenCalledWith(expect.objectContaining({
      source: 'attachment-upload',
      batchId: 'batch-upload-6',
      correlationId: body.error.requestId,
    }));
  });

  it('redacts an integrity failure rather than confirming what the path looked like', async () => {
    const { store: real } = await diskStore();
    const onInternalError = vi.fn();
    const store: AttachmentStore = {
      ...real,
      register: async () => {
        throw new AttachmentRejectedError({ reason: 'attachment-integrity', message: 'Attachment path is not canonical' });
      },
    };
    const { url } = await harness({ store, recordIncident: onInternalError });

    const response = await upload(url, { batch: 'batch-upload-7', name: 'a.txt' });

    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ error: { message: 'The file could not be attached. Try again; if it keeps failing, copy the request ID and report this problem.' } });
    expect(onInternalError).toHaveBeenCalledTimes(1);
  });

  it('passes resolveOwnerId\'s result through to store.register(), so the attachment becomes findable by that owner', async () => {
    const { store, url } = await harness({ resolveOwnerId: () => 'owner-http-01' });

    const response = await upload(url, { batch: 'batch-upload-owner-1', name: 'mine.txt' });

    expect(response.status).toBe(201);
    const pending = await store.listPendingForOwner({ ownerId: 'owner-http-01' });
    expect(pending.map((a) => a.name)).toEqual(['mine.txt']);
  });

  it('registers ownerless (findable by nobody) when resolveOwnerId is not wired at all', async () => {
    const { store, url } = await harness();

    const response = await upload(url, { batch: 'batch-upload-owner-2', name: 'orphan.txt' });

    expect(response.status).toBe(201);
    // No ownerId was ever supplied, so no owner — including one that happens to ask for the empty
    // string — can find it through the discovery method.
    expect(await store.listPendingForOwner({ ownerId: '' })).toEqual([]);
  });

  it('reports a body already drained by an upstream parser instead of calling it empty', async () => {
    const onInternalError = vi.fn();
    // The exact real-world shape of this: the harness's app-wide JSON body parser, and a user
    // dropping a `.json` file, whose browser-assigned content type that parser then claims.
    const { url } = await harness({ recordIncident: onInternalError });

    const response = await upload(url, {
      batch: 'batch-upload-8',
      name: 'data.json',
      body: JSON.stringify({ real: 'content' }),
      contentType: 'application/json',
    });

    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ error: { message: 'The file could not be attached. Try again; if it keeps failing, copy the request ID and report this problem.' } });
    expect(onInternalError).toHaveBeenCalledWith(expect.objectContaining({
      error: expect.objectContaining({ reason: 'attachment-body-consumed' }),
    }));
  });

  it('leaves a raw upload untouched when a JSON parser is mounted but does not claim it', async () => {
    const { url } = await harness();

    const response = await upload(url, {
      batch: 'batch-upload-9',
      name: 'a.bin',
      body: 'raw bytes',
      contentType: 'application/octet-stream',
    });

    expect(response.status).toBe(201);
    expect((await response.json() as { attachment: StoredAttachment }).attachment.size).toBe(9);
  });

  it('defaults an omitted filename to a safe placeholder', async () => {
    const { url } = await harness();

    const response = await upload(url, { batch: 'batch-upload-10', body: 'no name given' });

    expect(response.status).toBe(201);
    expect((await response.json() as { attachment: StoredAttachment }).attachment.name)
      .toBe('attachment');
  });

  it('falls back to an empty batch id when the query parameter is repeated', async () => {
    const { url } = await harness();

    // Two `batch` values arrive as an array, which is not a batch id — it must fail closed rather
    // than silently picking one.
    const response = await fetch(`${url}?batch=batch-aaaa1&batch=batch-aaaa2&name=a.txt`, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: 'x',
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { message: 'Invalid attachment batch' } });
  });
});

describe('DELETE /api/attachments', () => {
  it('deletes the named unclaimed uploads and answers 204 with no body', async () => {
    const { url, store } = await harness();
    const staged = await stage(store, 'batch-delete-1', 'a.txt', 'a');

    const response = await fetch(url, {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ batchId: 'batch-delete-1', paths: [staged.attachment.path] }),
    });

    expect(response.status).toBe(204);
    expect(await response.text()).toBe('');
    await expect(stat(staged.filePath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it.each([undefined, 'owner'])('lets an ownerless guest clean up only an ownerless upload (upload owner: %s)', async uploadOwner => {
    const { url, store } = await harness({ resolveOwnerId: () => undefined });
    const batchId = 'batch-delete-guest';
    const { attachment, filePath } = await stage(store, batchId, 'notes.txt', 'notes', uploadOwner);
    const response = await fetch(url, {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ batchId, paths: [attachment.path] }),
    });
    expect(response.status).toBe(204);
    if (uploadOwner) await expect(stat(filePath)).resolves.toBeDefined();
    else await expect(stat(filePath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rejects a malformed cleanup request', async () => {
    const { url } = await harness();
    const bodies = [
      undefined,
      { paths: [] },
      { batchId: 'batch-delete-2' },
      { batchId: 'batch-delete-2', paths: 'not-an-array' },
      { batchId: 'batch-delete-2', paths: [1, 2] },
      { batchId: 'batch-delete-2', paths: Array.from({ length: 11 }, (_, i) => `attachment:${i}`) },
    ];

    for (const body of bodies) {
      const response = await fetch(url, {
        method: 'DELETE',
        headers: { 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({
        error: { message: 'Invalid attachment cleanup request' },
      });
    }
  });


  it('honours a raised maxCleanupPaths', async () => {
    const { url } = await harness({ maxCleanupPaths: 12 });

    const response = await fetch(url, {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        batchId: 'batch-delete-3',
        paths: Array.from({ length: 11 }, (_, i) => `attachment:${i}`),
      }),
    });

    expect(response.status).toBe(204);
  });

  it('reports an unusable batch id as a client error, not an internal one', async () => {
    const { url, recordIncident } = await harness();

    const response = await fetch(url, {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ batchId: 'bad', paths: [] }),
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { message: 'Invalid attachment batch' } });
    expect(recordIncident).not.toHaveBeenCalled();
  });

  it('redacts an unexpected cleanup failure behind a correlation id', async () => {
    const { store: real } = await diskStore();
    const onInternalError = vi.fn();
    const store: AttachmentStore = {
      ...real,
      deleteUnclaimed: async () => {
        throw new Error('EACCES: /Users/someone/secret/uploads');
      },
    };
    const { url } = await harness({ store, recordIncident: onInternalError });

    const response = await fetch(url, {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ batchId: 'batch-delete-4', paths: [] }),
    });

    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ error: { message: 'The attachment could not be removed. Try again; if it keeps failing, copy the request ID and report this problem.' } });
    expect(onInternalError).toHaveBeenCalledWith(expect.objectContaining({
      source: 'attachment-cleanup',
      batchId: 'batch-delete-4',
    }));
  });
});

describe('attachment routes — same-origin guard', () => {
  it('rejects a cross-origin request on both routes when the guard is on', async () => {
    const { url } = await harness({ requireSameOrigin: true });

    const posted = await fetch(`${url}?batch=batch-origin-1&name=a.txt`, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream', origin: 'http://evil.example' },
      body: 'blocked',
    });
    const deleted = await fetch(url, {
      method: 'DELETE',
      headers: { 'content-type': 'application/json', origin: 'http://evil.example' },
      body: JSON.stringify({ batchId: 'batch-origin-1', paths: [] }),
    });

    expect(posted.status).toBe(403);
    expect(await posted.json()).toMatchObject({ error: { code: 'FORBIDDEN' } });
    expect(deleted.status).toBe(403);
  });

  it('accepts a same-origin request when the guard is on', async () => {
    const { url } = await harness({ requireSameOrigin: true });
    const origin = new URL(url).origin;

    const response = await fetch(`${url}?batch=batch-origin-2&name=a.txt`, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream', origin },
      body: 'allowed',
    });

    expect(response.status).toBe(201);
  });

  it('defaults the guard on, so a host must opt out deliberately', async () => {
    const { store } = await diskStore();
    const app = express();
    const { adapter: adapter, portRef: adapterPortRef } = createLocalTestOrigin({}, { port: 0 });
    mountAttachmentRoutes({ app, deps: { store }, adapter });
    const server: Server = app.listen(0);
    await new Promise((ready) => server.once('listening', ready));
    const { port } = server.address() as { port: number };
    adapterPortRef.current = port;
    cleanups.push(
      () => new Promise<void>((closed) => {
        server.close(() => closed());
      }),
    );

    const response = await fetch(
      `http://127.0.0.1:${port}${ATTACHMENTS_ROUTE_PATH}?batch=batch-origin-3&name=a.txt`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/octet-stream', origin: 'http://evil.example' },
        body: 'blocked',
      },
    );

    expect(response.status).toBe(403);
  });
});

describe('attachment routes — origin guard throwing before either handler starts', () => {
  // `passesOriginGuard` runs ahead of `handleAttachmentUpload`/`handleAttachmentCleanup` inside
  // `attachmentUploadRoutes`/`attachmentCleanupRoutes`'s `app.post`/`app.delete` callbacks — see that function's own doc
  // for why (raw-stream upload, 204-no-body cleanup) it bypasses `mountJsonRoute`'s adapter, which
  // would otherwise have caught this for free. `guardSameOrigin`/`isLocalSameOrigin` are
  // Result/boolean-returning by contract, but `isLocalSameOrigin` unconditionally calls
  // `configuredAllowedOrigins({ config, env })` (origin-validation.ts), which really does throw on a malformed
  // `JINI_ALLOWED_ORIGINS` entry (a bare hostname with no `http(s)://` scheme, or a non-http(s)
  // scheme) — a genuine misconfiguration, not a hypothetical. Neither `app.post` nor `app.delete`
  // callback here has a try/catch of its own, and this route is mounted directly on `express()` (no
  // process-level guard exists anywhere in this package's path either), so before this fix that
  // throw became an unhandled rejection with nothing to catch it — the same crash class the
  // downstream product's decrypt-handler bug that prompted this sweep hit.
  it('does not leak an unhandled rejection when JINI_ALLOWED_ORIGINS is malformed, and keeps serving requests after', async () => {
    const rejections: unknown[] = [];
    const onUnhandledRejection = (reason: unknown): void => {
      rejections.push(reason);
    };
    process.on('unhandledRejection', onUnhandledRejection);
    const originalAllowedOrigins = process.env.JINI_ALLOWED_ORIGINS;
    // `process.env.X = undefined` coerces to the string `"undefined"` rather than clearing the
    // key — itself another malformed origin — so restoring an unset var needs `delete`, not a
    // plain reassignment.
    const restoreAllowedOrigins = (): void => {
      if (originalAllowedOrigins === undefined) delete process.env.JINI_ALLOWED_ORIGINS;
      else process.env.JINI_ALLOWED_ORIGINS = originalAllowedOrigins;
    };
    try {
      const { url } = await harness({ requireSameOrigin: true });
      const origin = new URL(url).origin;
      process.env.JINI_ALLOWED_ORIGINS = 'not-a-valid-origin';

      // A handler whose returned promise rejects with nothing to catch it never calls `res.end()`,
      // so this specific request would hang forever if awaited — firing it without awaiting is the
      // whole point: it is exactly how Express itself invokes every handler (return value ignored).
      // The client aborts its own end shortly after so the socket doesn't stay open across the
      // `afterEach` `server.close()` below, which otherwise waits for every open connection; this
      // test awaits that abort settling itself, before returning, so cleanup never has to.
      const neverAnswered = fetch(`${url}?batch=batch-origin-guard-throw&name=a.txt`, {
        method: 'POST',
        headers: { 'content-type': 'application/octet-stream' },
        body: 'never answered',
        signal: AbortSignal.timeout(200),
      }).catch(() => undefined);
      // Unlike a direct in-process handler call, this request travels over a real loopback
      // socket — the server needs at least one real I/O poll cycle to receive and dispatch it
      // before the throw (if any) even happens, so a bare microtask/macrotask tick isn't enough
      // here the way it is for a mocked handler. 100ms is generous headroom over loopback latency.
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(rejections).toEqual([]);

      // Prove survival, not just silence: fix the config back and confirm the server still answers
      // a normal request afterward.
      restoreAllowedOrigins();
      const response = await fetch(`${url}?batch=batch-origin-guard-throw-2&name=b.txt`, {
        method: 'POST',
        headers: { 'content-type': 'application/octet-stream', origin },
        body: 'still alive',
      });
      expect(response.status).toBe(201);

      await neverAnswered;
    } finally {
      restoreAllowedOrigins();
      process.off('unhandledRejection', onUnhandledRejection);
    }
  });
});

describe('attachment routes — recording host reporter', () => {
  it('records one attachment incident with the owning fixture reporter and correlated ERR id', async () => {
    const fixture = createRouteTestErrors();
    const { store: real } = await diskStore();
    const store: AttachmentStore = {
      ...real,
      register: async () => {
        throw new Error('boom');
      },
    };
    const { url } = await harness({ store, errors: fixture.errors });

    const response = await upload(url, { batch: 'batch-sink-1', name: 'a.txt' });

    expect(response.status).toBe(500);
    const body = await response.json() as { error: { requestId: string } };
    expect(fixture.entries).toHaveLength(1);
    expect(fixture.reports).toHaveLength(1);
    expect(body.error.requestId).toBe('ERR-AAAA-BBBB-CCCC-0001');
    expect(fixture.entries[0]?.meta).toMatchObject({ errorId: body.error.requestId, label: 'Error' });
    expect(fixture.reports[0]?.context.incidentId).toBe(body.error.requestId);
    expect(JSON.stringify(body)).not.toContain('boom');
  });
});

// ---------------------------------------------------------------------------
// Restart survival (`retainAcrossRestarts`)
// ---------------------------------------------------------------------------

/** Pinned deliberately: this is an on-disk format, so a rename is a compatibility event and must
 *  fail a test rather than silently orphan every sidecar a previous version wrote. */
const SIDECAR_DIRECTORY = '.records';

/** Stands a retaining store up over an existing root — the second call is the "restart". Never
 *  registers a `dispose()` cleanup, because disposing is what these tests must NOT do; the temp
 *  root's own `rm -rf` is what cleans up. */
async function retainingStore(root: string): Promise<AttachmentStore> {
  return createDiskAttachmentStore({ uploadDirectory: root }, { retainAcrossRestarts: true });
}

function sidecarPath(root: string, id: string): string {
  return resolve(root, SIDECAR_DIRECTORY, attachmentSidecarFileName({ id }));
}

/** Recreates the pre-timestamp disk format without changing the registered file's identity. */
async function makeLegacySidecar({ root, id }: { readonly root: string; readonly id: string }, _optional: Record<string, never> = {}): Promise<Record<string, unknown>> {
  const path = sidecarPath(root, id);
  const legacy = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;
  delete legacy.mtimeMs;
  delete legacy.ctimeMs;
  await writeFile(path, JSON.stringify(legacy));
  return legacy;
}

describe('createDiskAttachmentStore — retainAcrossRestarts', () => {
  it('accepts a legacy sidecar and atomically backfills timestamps from the verified file', async () => {
    const root = await tempDirectory();
    const first = await retainingStore(root);
    const staged = await stage(first, 'batch-legacy-1', 'upload.bin', 'the only copy', 'admin-1');
    const legacy = await makeLegacySidecar({ root, id: staged.attachment.path });
    const sidecar = sidecarPath(root, staged.attachment.path);
    const before = await stat(sidecar);
    const fileInfo = await stat(staged.filePath);

    const second = await retainingStore(root);

    expect(JSON.parse(await readFile(sidecar, 'utf8'))).toEqual({
      ...legacy, mtimeMs: fileInfo.mtimeMs, ctimeMs: fileInfo.ctimeMs,
    });
    // A new inode proves replacement rather than an in-place write that a crash could truncate.
    expect((await stat(sidecar)).ino).not.toBe(before.ino);
    expect((await stat(sidecar)).mode & 0o777).toBe(0o600);
    expect(await readdir(resolve(root, SIDECAR_DIRECTORY))).toEqual([attachmentSidecarFileName({ id: staged.attachment.path })]);
    await expect(second.claim({ attachments: [staged.attachment], runId: 'run-legacy' })).resolves.toEqual({
      attachments: [{ path: staged.filePath, name: 'upload.bin', kind: 'file', size: 13 }],
      batchDirectory: staged.batchDirectory,
    });
    expect(await readFile(staged.filePath, 'utf8')).toBe('the only copy');
  });

  it('still rejects a different-size file described by a legacy sidecar', async () => {
    const root = await tempDirectory();
    const first = await retainingStore(root);
    const staged = await stage(first, 'batch-legacy-2', 'upload.bin', 'original', 'admin-1');
    await makeLegacySidecar({ root, id: staged.attachment.path });
    const before = await stat(staged.filePath);
    await writeFile(staged.filePath, 'different size');
    expect((await stat(staged.filePath)).ino).toBe(before.ino);

    const second = await retainingStore(root);

    expect(await second.listPendingForOwner({ ownerId: 'admin-1' })).toEqual([]);
    await expect(second.claim({ attachments: [staged.attachment], runId: 'run-legacy-size' })).rejects.toMatchObject({ reason: 'attachment-unknown-or-claimed' });
  });

  it('keeps every valid legacy entry, including ownerless files, across repeated restarts', async () => {
    const root = await tempDirectory();
    const first = await retainingStore(root);
    const owned = await stage(first, 'batch-legacy-3', 'owned.bin', 'owned bytes', 'admin-1');
    const ownerless = await stage(first, 'batch-legacy-4', 'ownerless.bin', 'ownerless bytes');
    for (const staged of [owned, ownerless]) await makeLegacySidecar({ root, id: staged.attachment.path });

    await retainingStore(root);
    const third = await retainingStore(root);

    expect((await third.listPendingForOwner({ ownerId: 'admin-1' })).map((entry) => entry.ref)).toEqual([owned.attachment.path]);
    for (const staged of [owned, ownerless]) {
      expect(await readFile(staged.filePath, 'utf8')).toBe(staged === owned ? 'owned bytes' : 'ownerless bytes');
      expect(JSON.parse(await readFile(sidecarPath(root, staged.attachment.path), 'utf8'))).toMatchObject({
        id: staged.attachment.path, mtimeMs: (await stat(staged.filePath)).mtimeMs, ctimeMs: (await stat(staged.filePath)).ctimeMs,
      });
    }
    expect((await readdir(root)).sort()).toEqual([SIDECAR_DIRECTORY, 'batch-legacy-3', 'batch-legacy-4']);
    expect((await readdir(resolve(root, SIDECAR_DIRECTORY))).sort()).toEqual([
      attachmentSidecarFileName({ id: owned.attachment.path }), attachmentSidecarFileName({ id: ownerless.attachment.path }),
    ].sort());
  });

  it('keeps an unclaimed upload AND its listing across a restart (the acceptance bar)', async () => {
    const root = await tempDirectory();
    const first = await retainingStore(root);
    const staged = await stage(first, 'f721cf3a-batch-x', 'upload.bin', 'the only copy', 'admin-1');

    // The daemon dies (a watcher restart, a crash — the store cannot tell) and comes back.
    const second = await retainingStore(root);

    await expect(readFile(staged.filePath, 'utf8')).resolves.toBe('the only copy');
    expect(await second.listPendingForOwner({ ownerId: 'admin-1' })).toEqual([
      {
        ref: staged.attachment.path,
        name: 'upload.bin',
        kind: 'file',
        size: 'the only copy'.length,
        createdAt: expect.any(Number),
      },
    ]);
    // The whole point of listing it: the ref is still redeemable for the real path.
    await expect(second.claim({ attachments: [staged.attachment], runId: 'run-after-restart' })).resolves.toEqual({
      attachments: [{ path: staged.filePath, name: 'upload.bin', kind: 'file', size: 13 }],
      batchDirectory: staged.batchDirectory,
    });
  });

  it('persists an ownerless attachment too — the file survives, but listing still excludes it', async () => {
    const root = await tempDirectory();
    const first = await retainingStore(root);
    // No ownerId: a host that never wired `resolveOwnerId`. `listPendingForOwner` must not become a
    // wildcard just because the record now survives a restart.
    const staged = await stage(first, 'batch-ownerless-1', 'upload.bin', 'bytes');

    const second = await retainingStore(root);

    await expect(readFile(staged.filePath, 'utf8')).resolves.toBe('bytes');
    expect(await second.listPendingForOwner({ ownerId: 'admin-1' })).toEqual([]);
    // Still redeemable by whoever holds the capability id, which is the only reach it ever had.
    await expect(second.claim({ attachments: [staged.attachment], runId: 'run-ownerless' })).resolves.toMatchObject({
      attachments: [{ path: staged.filePath, name: 'upload.bin' }],
    });
  });

  it('still empties the directory when the option is left off, exactly as before', async () => {
    const root = await tempDirectory();
    const first = await retainingStore(root);
    const staged = await stage(first, 'batch-default-1', 'upload.bin', 'gone', 'admin-1');

    const second = await createDiskAttachmentStore({ uploadDirectory: root });

    await expect(stat(staged.filePath)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await second.listPendingForOwner({ ownerId: 'admin-1' })).toEqual([]);
    // The sidecars go too — a default store leaves nothing behind for a later retaining one to find.
    await expect(stat(resolve(root, SIDECAR_DIRECTORY))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('refuses to adopt a file swapped between the two processes, and deletes it', async () => {
    const root = await tempDirectory();
    const first = await retainingStore(root);
    const staged = await stage(first, 'batch-swapped-1', 'upload.bin', 'original', 'admin-1');
    const registered = await stat(staged.filePath);
    expect(JSON.parse(await readFile(sidecarPath(root, staged.attachment.path), 'utf8'))).toMatchObject({
      mtimeMs: registered.mtimeMs, ctimeMs: registered.ctimeMs,
    });
    await writeFile(staged.filePath, 'tampered', { mode: 0o600 });
    await utimes(staged.filePath, registered.atime, new Date(registered.mtimeMs + 1000));
    expect((await stat(staged.filePath)).ino).toBe(registered.ino);
    expect((await stat(staged.filePath)).size).toBe(registered.size);

    const second = await retainingStore(root);

    expect(await second.listPendingForOwner({ ownerId: 'admin-1' })).toEqual([]);
    await expect(stat(staged.filePath)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(stat(sidecarPath(root, staged.attachment.path))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('deletes an upload no sidecar describes, so never-wiping cannot grow the directory forever', async () => {
    const root = await tempDirectory();
    await retainingStore(root);
    const orphanBatch = resolve(root, 'batch-orphaned-1');
    await mkdir(orphanBatch, { recursive: true, mode: 0o700 });
    const orphanFile = resolve(orphanBatch, 'orphan.bin');
    await writeFile(orphanFile, 'left by a version that did not write sidecars');
    // A plain file sitting at the upload root — not a batch directory at all.
    const rootDebris = resolve(root, 'debris.bin');
    await writeFile(rootDebris, 'debris');

    await retainingStore(root);

    await expect(stat(orphanFile)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(stat(orphanBatch)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(stat(rootDebris)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('keeps a sibling upload in the same batch while deleting the unadopted one', async () => {
    const root = await tempDirectory();
    const first = await retainingStore(root);
    const kept = await stage(first, 'batch-mixed-11', 'kept.bin', 'kept', 'admin-1');
    const strayInSameBatch = resolve(kept.batchDirectory, 'stray.bin');
    await writeFile(strayInSameBatch, 'never registered');

    const second = await retainingStore(root);

    await expect(readFile(kept.filePath, 'utf8')).resolves.toBe('kept');
    await expect(stat(strayInSameBatch)).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await second.listPendingForOwner({ ownerId: 'admin-1' })).map((a) => a.name)).toEqual(['kept.bin']);
  });

  it('drops a record whose sidecar is unreadable or is not JSON at all', async () => {
    const root = await tempDirectory();
    const first = await retainingStore(root);
    const staged = await stage(first, 'batch-corrupt-1', 'upload.bin', 'bytes', 'admin-1');
    await writeFile(sidecarPath(root, staged.attachment.path), '{ truncated by a kill mid-w');

    const second = await retainingStore(root);

    expect(await second.listPendingForOwner({ ownerId: 'admin-1' })).toEqual([]);
    await expect(stat(staged.filePath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('does not adopt a record that has already outlived the retention window', async () => {
    const root = await tempDirectory();
    const first = await retainingStore(root);
    const staged = await stage(first, 'batch-expired-1', 'upload.bin', 'stale', 'admin-1');

    const adopted = await loadPersistedAttachments({ canonicalUploadDirectory: await realpath(root), retentionMs: 1_000 }, { now: Date.now() + 60 * 60 * 1_000 });

    expect([...adopted.values()]).toEqual([]);
    await expect(stat(staged.filePath)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(stat(sidecarPath(root, staged.attachment.path))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('removes the sidecar when the record is deleted, so nothing readopts it', async () => {
    const root = await tempDirectory();
    const first = await retainingStore(root);
    const staged = await stage(first, 'batch-deleted-1', 'upload.bin', 'bytes', 'admin-1');
    await first.deleteUnclaimed({ batchId: 'batch-deleted-1', paths: [staged.attachment.path], ownerId: 'other' });
    await expect(stat(sidecarPath(root, staged.attachment.path))).resolves.toBeDefined();
    await first.deleteUnclaimed({ batchId: 'batch-deleted-1', paths: [staged.attachment.path], ownerId: 'admin-1' });

    await expect(stat(sidecarPath(root, staged.attachment.path))).rejects.toMatchObject({ code: 'ENOENT' });
    const second = await retainingStore(root);
    expect(await second.listPendingForOwner({ ownerId: 'admin-1' })).toEqual([]);
  });

  it('leaves nothing behind after dispose(), so a clean shutdown still means a clean start', async () => {
    const root = await tempDirectory();
    const first = await retainingStore(root);
    const staged = await stage(first, 'batch-disposed-1', 'upload.bin', 'bytes', 'admin-1');
    await first.dispose();

    const second = await retainingStore(root);

    expect(await second.listPendingForOwner({ ownerId: 'admin-1' })).toEqual([]);
    await expect(stat(staged.filePath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('keeps accepting uploads after the whole upload folder is removed under a running store', async () => {
    const root = await tempDirectory();
    const store = await retainingStore(root);
    await rm(root, { recursive: true, force: true });

    const staged = await stage(store, 'batch-folder-gone-1', 'upload.bin', 'bytes', 'admin-1');

    expect((await stat(resolve(root, SIDECAR_DIRECTORY))).mode & 0o777).toBe(0o700);
    const restarted = await retainingStore(root);
    expect(await restarted.listPendingForOwner({ ownerId: 'admin-1' })).toMatchObject([{ ref: staged.attachment.path, name: 'upload.bin' }]);
  });

  it('fails the registration rather than accepting an attachment it could not persist', async () => {
    const root = await tempDirectory();
    const store = await retainingStore(root);
    // Replacing the sidecar directory with a regular file makes every sidecar write fail ENOTDIR —
    // a real filesystem failure rather than a mocked one.
    await rm(resolve(root, SIDECAR_DIRECTORY), { recursive: true, force: true });
    await writeFile(resolve(root, SIDECAR_DIRECTORY), 'not a directory');

    const batchDirectory = await store.createBatchDirectory({ batchId: 'batch-nopersist-1' });
    const filePath = resolve(batchDirectory, 'upload.bin');
    await writeFile(filePath, 'bytes', { mode: 0o600 });
    await expect(store.register({
      input: {
        batchId: 'batch-nopersist-1', path: filePath, name: 'upload.bin', kind: 'file', size: 5, ownerId: 'admin-1',
      }
    })).rejects.toMatchObject({ code: 'ENOTDIR' });

    // Rolled fully back: not listed, and the file the caller was told nothing about is gone.
    expect(await store.listPendingForOwner({ ownerId: 'admin-1' })).toEqual([]);
    await expect(stat(filePath)).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

describe('parsePersistedAttachment', () => {
  const root = '/uploads';
  const valid = {
    id: 'attachment:abc',
    filePath: '/uploads/batch-valid-1/file.bin',
    name: 'file.bin',
    kind: 'file',
    size: 4,
    batchId: 'batch-valid-1',
    dev: 1,
    ino: 2,
    mtimeMs: 4,
    ctimeMs: 5,
    createdAt: 3,
  };

  it('rebuilds a record and derives its batch directory from the upload root', () => {
    expect(parsePersistedAttachment({ raw: { ...valid, ownerId: 'admin-1' }, canonicalUploadDirectory: root })).toEqual({
      ...valid,
      batchDirectory: '/uploads/batch-valid-1',
      ownerId: 'admin-1',
    });
  });

  it('omits ownerId entirely when the sidecar carried none', () => {
    const parsed = parsePersistedAttachment({ raw: valid, canonicalUploadDirectory: root });
    expect(parsed).not.toHaveProperty('ownerId');
    expect(parsed?.batchDirectory).toBe('/uploads/batch-valid-1');
  });

  it('ignores a batchDirectory the sidecar tries to name, so a forged one cannot escape the root', () => {
    const forged = { ...valid, batchDirectory: '/etc' };
    expect(parsePersistedAttachment({ raw: forged, canonicalUploadDirectory: root })?.batchDirectory).toBe('/uploads/batch-valid-1');
  });

  it('rejects a filePath outside the batch directory its own batchId names', () => {
    expect(parsePersistedAttachment({ raw: { ...valid, filePath: '/etc/passwd' }, canonicalUploadDirectory: root })).toBeUndefined();
    expect(parsePersistedAttachment({ raw: { ...valid, filePath: '/uploads/batch-valid-1/nested/f.bin' }, canonicalUploadDirectory: root }))
      .toBeUndefined();
    expect(parsePersistedAttachment({ raw: { ...valid, filePath: '/uploads/batch-valid-1/../f.bin' }, canonicalUploadDirectory: root }))
      .toBeUndefined();
  });

  it('rejects a batchId that is not of the accepted shape', () => {
    for (const batchId of ['', 'short', '../escape', 'has/slash', 'has.dot', 'x'.repeat(81)]) {
      expect(parsePersistedAttachment({ raw: { ...valid, batchId }, canonicalUploadDirectory: root })).toBeUndefined();
    }
  });

  it('rejects anything that is not a record-shaped object', () => {
    for (const raw of [null, undefined, 'a string', 42, []]) {
      expect(parsePersistedAttachment({ raw, canonicalUploadDirectory: root })).toBeUndefined();
    }
  });

  it('accepts missing legacy timestamps, including either timestamp on its own', () => {
    for (const fields of [['mtimeMs'], ['ctimeMs'], ['mtimeMs', 'ctimeMs']]) {
      const legacy: Record<string, unknown> = { ...valid };
      for (const field of fields) delete legacy[field];
      expect(parsePersistedAttachment({ raw: legacy, canonicalUploadDirectory: root })).toEqual({
        ...legacy, batchDirectory: '/uploads/batch-valid-1',
      });
    }
  });

  it('rejects a record with a missing required field or any mistyped field', () => {
    for (const field of Object.keys(valid).filter((field) => field !== 'mtimeMs' && field !== 'ctimeMs')) {
      const missing: Record<string, unknown> = { ...valid };
      delete missing[field];
      expect(parsePersistedAttachment({ raw: missing, canonicalUploadDirectory: root })).toBeUndefined();
    }
    for (const field of Object.keys(valid)) {
      expect(parsePersistedAttachment({ raw: { ...valid, [field]: null }, canonicalUploadDirectory: root })).toBeUndefined();
    }
    expect(parsePersistedAttachment({ raw: { ...valid, size: '4' }, canonicalUploadDirectory: root })).toBeUndefined();
  });

  it('rejects a kind that is neither image nor file, and a non-string ownerId', () => {
    expect(parsePersistedAttachment({ raw: { ...valid, kind: 'video' }, canonicalUploadDirectory: root })).toBeUndefined();
    expect(parsePersistedAttachment({ raw: { ...valid, ownerId: 7 }, canonicalUploadDirectory: root })).toBeUndefined();
    expect(parsePersistedAttachment({ raw: { ...valid, kind: 'image' }, canonicalUploadDirectory: root })?.kind).toBe('image');
  });
});

describe('attachmentSidecarFileName', () => {
  it('reduces an id to the batch-id allowlist before appending the extension', () => {
    expect(attachmentSidecarFileName({ id: 'attachment:9f1e-2b' })).toBe('attachment_9f1e-2b.json');
    expect(attachmentSidecarFileName({ id: '../../etc/passwd' })).toBe('______etc_passwd.json');
  });
});

describe('prepareAttachmentStorage', () => {
  it('honours an explicit now, so an adoption decision can be made against a chosen clock', async () => {
    const root = await tempDirectory();
    const store = await retainingStore(root);
    const staged = await stage(store, 'batch-clock-1', 'upload.bin', 'bytes', 'admin-1');

    const canonicalUploadDirectory = await realpath(root);
    const kept = await prepareAttachmentStorage({ canonicalUploadDirectory, retainAcrossRestarts: true, retentionMs: 60_000 }, { now: Date.now() });
    expect([...kept.values()].map((r) => r.name)).toEqual(['upload.bin']);

    const expired = await prepareAttachmentStorage({ canonicalUploadDirectory, retainAcrossRestarts: true, retentionMs: 60_000 }, { now: Date.now() + 120_000 });
    expect([...expired.values()]).toEqual([]);
    await expect(stat(staged.filePath)).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

describe('removeUnadoptedUploads', () => {
  it('keeps every adopted file and removes everything else under the upload root', async () => {
    const root = await tempDirectory();
    const store = await retainingStore(root);
    const staged = await stage(store, 'batch-sweep-11', 'kept.bin', 'kept', 'admin-1');
    const strayBatch = resolve(root, 'batch-sweep-22');
    await mkdir(strayBatch, { recursive: true, mode: 0o700 });
    await writeFile(resolve(strayBatch, 'stray.bin'), 'stray');

    const adopted = new Map<string, AttachmentRecord>([
      [staged.attachment.path, {
        id: staged.attachment.path,
        filePath: staged.filePath,
        name: 'kept.bin',
        kind: 'file',
        size: 4,
        batchId: 'batch-sweep-11',
        batchDirectory: staged.batchDirectory,
        dev: 0,
        ino: 0,
        mtimeMs: 0,
        ctimeMs: 0,
        createdAt: 0,
      }],
    ]);
    await removeUnadoptedUploads({ canonicalUploadDirectory: await realpath(root), adopted });

    await expect(readFile(staged.filePath, 'utf8')).resolves.toBe('kept');
    await expect(stat(strayBatch)).rejects.toMatchObject({ code: 'ENOENT' });
    // The sidecar directory is never swept — it is not a batch.
    await expect(stat(resolve(root, SIDECAR_DIRECTORY))).resolves.toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// handleAttachmentUpload — every branch, called directly with a caller-owned slot counter
// ---------------------------------------------------------------------------

/**
 * Mounts `handleAttachmentUpload` itself (no origin guard, no `attachmentUploadRoutes`/`attachmentCleanupRoutes` wrapper)
 * so a test owns the `state` object and can stage `activeUploads` at a boundary and read it back
 * afterwards — the route-level cases above can only observe the limiter from outside.
 */
async function directUploadHarness(
  { deps, state }: { readonly deps: AttachmentsHttpDeps; readonly state: { activeUploads: number } },
  { jsonParser = false, reportInternalError }: { readonly jsonParser?: boolean; readonly reportInternalError?: ReturnType<typeof injectedRecordingReporter> } = {},
): Promise<string> {
  const app = express();
  if (jsonParser) app.use(express.json());
  const { adapter } = createLocalTestOrigin({}, { port: 0 });
  const host = testRouteHost({ context: adapter }, { reportInternalError });
  mountRoutes({ app, routes: [{ method: 'POST', path: ATTACHMENTS_ROUTE_PATH, handler: ({ request, locals }) => handleAttachmentUpload({ request, locals: locals ?? {}, deps, host, state }) }] }, { rawBody: true });
  const server: Server = app.listen(0);
  await new Promise((ready) => server.once('listening', ready));
  const { port } = server.address() as { port: number };
  cleanups.push(() => new Promise<void>((closed) => {
    server.close(() => closed());
  }));
  return `http://127.0.0.1:${port}${ATTACHMENTS_ROUTE_PATH}`;
}

/** A real disk store whose every method is a spy delegating to the real one. */
async function spiedStore(): Promise<{ root: string; store: AttachmentStore & {
  pruneExpired: ReturnType<typeof vi.fn<AttachmentStore['pruneExpired']>>;
  createBatchDirectory: ReturnType<typeof vi.fn<AttachmentStore['createBatchDirectory']>>;
  register: ReturnType<typeof vi.fn<AttachmentStore['register']>>;
  deleteUnclaimed: ReturnType<typeof vi.fn<AttachmentStore['deleteUnclaimed']>>;
} }> {
  const { root, store: real } = await diskStore();
  return {
    root,
    store: {
      ...real,
      pruneExpired: vi.fn(real.pruneExpired),
      createBatchDirectory: vi.fn(real.createBatchDirectory),
      register: vi.fn(real.register),
      deleteUnclaimed: vi.fn(real.deleteUnclaimed),
    },
  };
}

describe('handleAttachmentUpload', () => {
  it('recovers when another upload tidies the shared batch before this upload opens its file', async () => {
    const { store } = await spiedStore();
    const createBatchDirectory = store.createBatchDirectory.getMockImplementation()!;
    let resumeUpload!: () => void;
    const paused = new Promise<void>((resolvePaused) => { resumeUpload = resolvePaused; });
    let announceDirectory!: (directory: string) => void;
    const directoryReady = new Promise<string>((resolveReady) => { announceDirectory = resolveReady; });
    store.createBatchDirectory.mockImplementationOnce(async (...args) => {
      const directory = await createBatchDirectory(...args);
      announceDirectory(directory);
      await paused;
      return directory;
    });
    const deleteUnclaimed = store.deleteUnclaimed.getMockImplementation()!;
    let announceCleanup!: () => void;
    const cleanupFinished = new Promise<void>((resolveCleanup) => { announceCleanup = resolveCleanup; });
    store.deleteUnclaimed.mockImplementationOnce(async (...args) => {
      await deleteUnclaimed(...args);
      announceCleanup();
    });
    const state = { activeUploads: 0 };
    const url = await directUploadHarness({ deps: { store }, state });
    const pendingUpload = upload(url, { batch: 'batch-race-open', name: 'kept.txt', body: 'kept' });
    let response!: Response;
    try {
      const directory = await directoryReady;
      const emptyUpload = await upload(url, { batch: 'batch-race-open', name: 'empty.txt', body: '' });
      expect(emptyUpload.status).toBe(400);
      await cleanupFinished;
      await expect(stat(directory)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      resumeUpload();
      response = await pendingUpload;
    }
    expect(response.status).toBe(201);
    const { attachment } = await response.json() as { attachment: StoredAttachment };
    const claim = await store.claim({ attachments: [attachment], runId: 'run-race' });
    await expect(readFile(claim.attachments[0]!.path, 'utf8')).resolves.toBe('kept');
    expect(state.activeUploads).toBe(0);
  });

  it('retries a batch removed before chmod without consuming or duplicating the upload body', async () => {
    const { store } = await spiedStore();
    store.createBatchDirectory.mockRejectedValueOnce(Object.assign(new Error('batch removed before chmod'), { code: 'ENOENT' }));
    const state = { activeUploads: 0 };
    const url = await directUploadHarness({ deps: { store }, state });

    const response = await upload(url, { batch: 'batch-race-chmod', name: 'kept.txt', body: 'whole body' });

    expect(response.status).toBe(201);
    expect(store.createBatchDirectory).toHaveBeenCalledTimes(2);
    const { attachment } = await response.json() as { attachment: StoredAttachment };
    const claim = await store.claim({ attachments: [attachment], runId: 'run-chmod' });
    await expect(readFile(claim.attachments[0]!.path, 'utf8')).resolves.toBe('whole body');
    expect(state.activeUploads).toBe(0);
  });

  it.each([{ code: 'ENOENT', attempts: 2 }, { code: 'EACCES', attempts: 1 }])(
    'bounds preparation attempts for $code and releases the upload slot',
    async ({ code, attempts }) => {
      const { store } = await spiedStore();
      store.createBatchDirectory.mockRejectedValue(Object.assign(new Error('preparation failed'), { code }));
      const onInternalError = vi.fn();
      const state = { activeUploads: 0 };
      const url = await directUploadHarness({ deps: { store }, state }, { reportInternalError: injectedRecordingReporter({ record: onInternalError }) });

      const response = await upload(url, { batch: 'batch-race-failure', name: 'a.txt', body: 'body' });

      expect(response.status).toBe(500);
      expect(store.createBatchDirectory).toHaveBeenCalledTimes(attempts);
      expect(store.register).not.toHaveBeenCalled();
      expect(onInternalError).toHaveBeenCalledTimes(1);
      expect(state.activeUploads).toBe(0);
    },
  );

  it('serves an upload while one slot under the default cap of 4 is free, and releases its slot', async () => {
    const { store } = await spiedStore();
    const state = { activeUploads: 3 };
    const url = await directUploadHarness({ deps: { store }, state });

    const response = await upload(url, { batch: 'batch-direct-1', name: 'a.txt' });

    expect(response.status).toBe(201);
    expect(state.activeUploads).toBe(3);
  });

  it('refuses at the default cap of 4 with 429 before touching the store or taking a slot', async () => {
    const { store } = await spiedStore();
    const state = { activeUploads: 4 };
    const url = await directUploadHarness({ deps: { store }, state });

    const response = await upload(url, { batch: 'batch-direct-2', name: 'a.txt' });

    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({
      error: { code: 'RATE_LIMITED', message: 'Too many attachment uploads are in progress' },
    });
    expect(state.activeUploads).toBe(4);
    expect(store.pruneExpired).not.toHaveBeenCalled();
    expect(store.deleteUnclaimed).not.toHaveBeenCalled();
  });

  it('honours an explicit maxConcurrentUploads above the default', async () => {
    const { store } = await spiedStore();
    const state = { activeUploads: 4 };
    const url = await directUploadHarness({ deps: { store, maxConcurrentUploads: 5 }, state });

    const response = await upload(url, { batch: 'batch-direct-3', name: 'a.txt' });

    expect(response.status).toBe(201);
    expect(state.activeUploads).toBe(4);
  });

  it('checks the concurrency cap before the drained-body check', async () => {
    const { store } = await spiedStore();
    const onInternalError = vi.fn();
    const state = { activeUploads: 1 };
    const url = await directUploadHarness({ deps: { store, maxConcurrentUploads: 1 }, state }, { reportInternalError: injectedRecordingReporter({ record: onInternalError }), jsonParser: true });

    const response = await upload(url, { batch: 'batch-direct-4', name: 'a.json', body: '{}', contentType: 'application/json' });

    expect(response.status).toBe(429);
    expect(onInternalError).not.toHaveBeenCalled();
  });

  it('refuses a drained body as an internal error naming the mount order, without a slot or the store', async () => {
    const { store } = await spiedStore();
    const onInternalError = vi.fn();
    const state = { activeUploads: 0 };
    const url = await directUploadHarness({ deps: { store }, state }, { reportInternalError: injectedRecordingReporter({ record: onInternalError }), jsonParser: true });

    const response = await upload(url, { batch: 'batch-direct-5', name: 'a.json', body: '{"a":1}', contentType: 'application/json' });

    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ error: { code: 'INTERNAL_ERROR', message: 'The file could not be attached. Try again; if it keeps failing, copy the request ID and report this problem.' } });
    expect(onInternalError).toHaveBeenCalledWith(expect.objectContaining({
      source: 'attachment-upload',
      batchId: 'batch-direct-5',
      error: expect.objectContaining({
        reason: 'attachment-body-consumed',
        message: `the request body was already consumed before ${ATTACHMENTS_ROUTE_PATH} received it — mount this route pack before any global body parser, or scope that parser to skip this path`,
      }),
    }));
    expect(state.activeUploads).toBe(0);
    expect(store.pruneExpired).not.toHaveBeenCalled();
    expect(store.deleteUnclaimed).not.toHaveBeenCalled();
  });

  it('accepts a body of exactly the default 100 MiB cap', async () => {
    const { store } = await spiedStore();
    const url = await directUploadHarness({ deps: { store }, state: { activeUploads: 0 } });

    const response = await upload(url, { batch: 'batch-direct-6', name: 'big.bin', body: new Uint8Array(100 * 1024 * 1024) });

    expect(response.status).toBe(201);
    expect((await response.json() as { attachment: StoredAttachment }).attachment.size).toBe(100 * 1024 * 1024);
  });

  it('refuses one byte past the default 100 MiB cap with 413', async () => {
    const { store } = await spiedStore();
    const state = { activeUploads: 0 };
    const url = await directUploadHarness({ deps: { store }, state });

    const response = await upload(url, { batch: 'batch-direct-7', name: 'big.bin', body: new Uint8Array(100 * 1024 * 1024 + 1) });

    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({
      error: { code: 'PAYLOAD_TOO_LARGE', message: 'Each attachment must be 100 MB or smaller' },
    });
    expect(store.register).not.toHaveBeenCalled();
    expect(state.activeUploads).toBe(0);
  });

  it('registers a server-named file inside the batch directory, keeping at most 12 suffix characters', async () => {
    const { store } = await spiedStore();
    const url = await directUploadHarness({ deps: { store }, state: { activeUploads: 0 } });

    const response = await upload(url, { batch: 'batch-direct-8', name: '../x/report.verylongextension', body: PNG });

    expect(response.status).toBe(201);
    const batchDirectory = await store.createBatchDirectory.mock.results[0]?.value;
    const input = store.register.mock.calls[0]?.[0].input;
    expect(input).toEqual({
      batchId: 'batch-direct-8',
      path: expect.stringMatching(/[a-f0-9-]{36}\.verylongext$/u),
      name: 'report.verylongextension',
      kind: 'image',
      size: PNG.byteLength,
    });
    expect(dirname(input?.path ?? '')).toBe(batchDirectory);
  });

  it('gives a name without an extension no suffix at all', async () => {
    const { store } = await spiedStore();
    const url = await directUploadHarness({ deps: { store }, state: { activeUploads: 0 } });

    await upload(url, { batch: 'batch-direct-9', name: 'README', body: 'x' });

    expect(store.register.mock.calls[0]?.[0].input.path).toMatch(/\/[a-f0-9-]{36}$/u);
  });

  it('omits ownerId entirely when resolveOwnerId answers undefined', async () => {
    const { store } = await spiedStore();
    const resolveOwnerId = vi.fn(() => undefined);
    const url = await directUploadHarness({ deps: { store, resolveOwnerId }, state: { activeUploads: 0 } });

    await upload(url, { batch: 'batch-direct-10', name: 'a.txt' });

    expect(resolveOwnerId).toHaveBeenCalledTimes(1);
    expect(store.register.mock.calls[0]?.[0].input).not.toHaveProperty('ownerId');
  });

  it('passes a resolved ownerId to register', async () => {
    const { store } = await spiedStore();
    const url = await directUploadHarness({ deps: { store, resolveOwnerId: () => 'owner-direct' }, state: { activeUploads: 0 } });

    await upload(url, { batch: 'batch-direct-11', name: 'a.txt' });

    expect(store.register.mock.calls[0]?.[0].input).toMatchObject({ ownerId: 'owner-direct' });
  });

  it('deletes a zero-byte file, never registers it, and tidies the empty batch directory', async () => {
    const { store } = await spiedStore();
    const state = { activeUploads: 0 };
    const url = await directUploadHarness({ deps: { store }, state });

    const response = await upload(url, { batch: 'batch-direct-12', name: 'empty.txt', body: '' });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: 'BAD_REQUEST', message: 'Attachment is empty' } });
    expect(store.register).not.toHaveBeenCalled();
    const batchDirectory = await store.createBatchDirectory.mock.results[0]?.value;
    await expect(stat(batchDirectory as string)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(store.deleteUnclaimed).toHaveBeenCalledWith({ batchId: 'batch-direct-12', paths: [] });
    expect(state.activeUploads).toBe(0);
  });

  it('runs the empty-path directory tidy after a success too, without deleting the upload', async () => {
    const { store } = await spiedStore();
    const url = await directUploadHarness({ deps: { store }, state: { activeUploads: 0 } });

    await upload(url, { batch: 'batch-direct-13', name: 'a.txt', body: 'kept' });

    expect(store.deleteUnclaimed).toHaveBeenCalledWith({ batchId: 'batch-direct-13', paths: [] });
    const path = store.register.mock.calls[0]?.[0].input.path ?? '';
    expect(await readFile(path, 'utf8')).toBe('kept');
  });

  it('swallows a failing directory tidy, so a successful upload still answers 201 and frees its slot', async () => {
    const { store } = await spiedStore();
    store.deleteUnclaimed.mockRejectedValue(new Error('tidy failed'));
    const onInternalError = vi.fn();
    const state = { activeUploads: 0 };
    const url = await directUploadHarness({ deps: { store }, state }, { reportInternalError: injectedRecordingReporter({ record: onInternalError }) });

    const response = await upload(url, { batch: 'batch-direct-14', name: 'a.txt' });

    expect(response.status).toBe(201);
    expect(onInternalError).not.toHaveBeenCalled();
    expect(state.activeUploads).toBe(0);
  });

  it('redacts a pruneExpired failure, stops before creating a batch, and frees its slot', async () => {
    const { store } = await spiedStore();
    store.pruneExpired.mockRejectedValue(new Error('prune exploded at /secret/path'));
    const onInternalError = vi.fn();
    const state = { activeUploads: 0 };
    const url = await directUploadHarness({ deps: { store }, state }, { reportInternalError: injectedRecordingReporter({ record: onInternalError }) });

    const response = await upload(url, { batch: 'batch-direct-15', name: 'a.txt' });

    expect(response.status).toBe(500);
    const body = await response.json() as { error: { message: string; requestId?: string } };
    expect(body.error.message).toBe('The file could not be attached. Try again; if it keeps failing, copy the request ID and report this problem.');
    expect(onInternalError).toHaveBeenCalledWith(expect.objectContaining({
      source: 'attachment-upload', batchId: 'batch-direct-15', correlationId: body.error.requestId,
    }));
    expect(store.createBatchDirectory).not.toHaveBeenCalled();
    expect(store.deleteUnclaimed).toHaveBeenCalledWith({ batchId: 'batch-direct-15', paths: [] });
    expect(state.activeUploads).toBe(0);
  });

  it('keeps a classified rejection from the store (an unusable batch) as its real 400', async () => {
    const { store } = await spiedStore();
    const onInternalError = vi.fn();
    const url = await directUploadHarness({ deps: { store }, state: { activeUploads: 0 } }, { reportInternalError: injectedRecordingReporter({ record: onInternalError }) });

    const response = await upload(url, { name: 'a.txt' });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { message: 'Invalid attachment batch' } });
    expect(store.createBatchDirectory).toHaveBeenCalledWith({ batchId: '' });
    expect(onInternalError).not.toHaveBeenCalled();
  });
});

describe('folder paths on uploads', () => {
  const send = (url: string, relativePath: string) =>
    fetch(`${url}?${new URLSearchParams({ batch: 'batch-folders-1', name: 'a.txt', relativePath })}`, { method: 'POST', body: 'x' });

  it('keeps same-named files from different folders apart', async () => {
    const { url, store } = await harness();
    const refs = [];
    for (const folder of ['one', 'two']) {
      const body = (await (await send(url, `${folder}/a.txt`)).json()) as { attachment: StoredAttachment };
      expect(body.attachment.relativePath).toBe(`${folder}/a.txt`);
      refs.push(body.attachment);
    }
    const claim = await store.claim({ attachments: refs, runId: 'run' });
    expect(claim.attachments.map((attachment) => attachment.relativePath)).toEqual(['one/a.txt', 'two/a.txt']);
  });

  it.each(['../a.txt', 'one/../../a.txt', '/etc/a.txt', 'C:\\a.txt', 'one\n/a.txt'])('refuses %j', async (relativePath) => {
    const { url } = await harness();
    const response = await send(url, relativePath);
    expect(response.status).toBe(400);
    expect(JSON.stringify(await response.json())).toContain('folder path must be relative');
  });
});
