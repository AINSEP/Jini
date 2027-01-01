import { verifiedObjects } from "../verified-objects.js";
import * as fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { openFileTreeProject } from './filesystem.js';

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof fs>();
  return { ...actual, open: vi.fn(actual.open) };
});

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true }); });

/** Every byte value once, so any text decoding on the way would change or refuse it. */
const IMAGE = Uint8Array.from({ length: 256 }, (_, index) => index);
const REPLACED = Uint8Array.from([0xff, 0xd8, 0xff, 0x00]);

async function fixture(historyLimit = 50) {
  const base = await fs.mkdtemp(join(tmpdir(), 'vibe-revision-read-')); roots.push(base);
  const input = { root: join(base, 'app'), stateDir: join(base, 'state'), policy: { allows: () => true } };
  await fs.mkdir(input.root); await fs.writeFile(join(input.root, 'index.ts'), '\uFEFFbefore');
  const project = await openFileTreeProject(input, { historyLimit });
  const { revision } = await project.applyTurn({ expectedRevision: await project.getRevision(), changes: [
    { kind: 'create', path: 'assets/photo.jpg', bytes: IMAGE },
  ] });
  const replaceImage = async (bytes: Uint8Array) => project.applyTurn({ expectedRevision: await project.getRevision(),
    changes: [{ kind: 'replace', path: 'assets/photo.jpg', bytes }] });
  return { input, project, replaceImage, revisionId: revision.revisionId };
}

test('a mixed revision lists text and binaries, and reads back identical bytes after the image is replaced', async () => {
  const { input, project, replaceImage, revisionId } = await fixture();
  await replaceImage(REPLACED);
  await fs.writeFile(join(input.root, 'index.ts'), 'uncaptured edit');
  const current = await project.getRevision();

  const saved = await project.readRevision({ revisionId });
  expect(saved.revisionId).toBe(revisionId);
  expect({ ...saved.parts }).toEqual({ 'index.ts': '\uFEFFbefore' });
  expect(saved.binaries).toEqual([
    { path: 'assets/photo.jpg', sha256: createHash('sha256').update(IMAGE).digest('hex'), size: IMAGE.byteLength },
  ]);
  const bytes = await project.readBytes({ revisionId, relativePath: 'assets/photo.jpg' });
  expect([...bytes]).toEqual([...IMAGE]);
  expect([...await project.readBytes({ revisionId, relativePath: 'index.ts' })]).toEqual([...new TextEncoder().encode('\uFEFFbefore')]);
  expect([...await project.readBytes({ revisionId: current.revisionId, relativePath: 'assets/photo.jpg' })]).toEqual([...REPLACED]);
  // Reading captured nothing: the outside edit is still waiting for the next capture.
  expect(await project.getRevision()).toEqual(current);
});

test('reading a saved revision after another writer commits keeps this session\'s undo history', async () => {
  const { input, project, revisionId } = await fixture();
  const other = await openFileTreeProject(input);
  await other.target.replacePart({ id: 'index.ts', content: 'other writer' });

  expect((await project.readRevision({ revisionId })).binaries).toHaveLength(1);
  expect(project.history.entries()).toHaveLength(1);
});

test('readBytes returns a buffer holding exactly the file', async () => {
  const { project, revisionId } = await fixture();
  const bytes = await project.readBytes({ revisionId, relativePath: 'assets/photo.jpg' });
  expect(bytes.byteOffset).toBe(0);
  expect(bytes.buffer.byteLength).toBe(IMAGE.byteLength);
});

test('readBytes refuses a path that is not in that revision', async () => {
  const { project, revisionId } = await fixture();
  for (const relativePath of ['assets/missing.jpg', '../app/index.ts']) {
    await expect(project.readBytes({ revisionId, relativePath })).rejects.toMatchObject({
      code: 'INVALID_PATH', message: `file not in revision ${revisionId}: ${relativePath}`,
    });
  }
});

test('both reads refuse a revision that is no longer kept', async () => {
  const { project, replaceImage, revisionId } = await fixture(1);
  await replaceImage(REPLACED);
  await replaceImage(Uint8Array.from([0xff]));

  const expired = { code: 'SNAPSHOT_EXPIRED', message: `revision ${revisionId} is no longer retained` };
  await expect(project.readRevision({ revisionId })).rejects.toMatchObject(expired);
  await expect(project.readBytes({ revisionId, relativePath: 'assets/photo.jpg' })).rejects.toMatchObject(expired);
});

test('lists manifest data without reading objects and keeps a pinned revision through reopen', async () => {
  const { input, project, replaceImage, revisionId } = await fixture(1);
  const pin = { revisionId, pinId: 'receipt-before' };
  const sha256 = createHash('sha256').update(IMAGE).digest('hex');
  const object = join(input.stateDir, 'objects', sha256);
  await fs.rename(object, join(input.stateDir, 'temporary-object'));
  expect(await project.listRevisionFiles!({ revisionId })).toEqual([
    { path: 'assets/photo.jpg', sha256, size: IMAGE.byteLength },
    { path: 'index.ts', sha256: createHash('sha256').update('\uFEFFbefore').digest('hex'), size: 9 },
  ]);
  await fs.rename(join(input.stateDir, 'temporary-object'), object);
  await project.pinRevision!(pin);
  await replaceImage(REPLACED);
  await replaceImage(Uint8Array.from([0xff]));
  await project.close();

  const reopened = await openFileTreeProject(input, { historyLimit: 1 });
  expect(await reopened.readBytes({ revisionId, relativePath: 'assets/photo.jpg' })).toEqual(IMAGE);
  await reopened.releaseRevisionPin!(pin);
  await reopened.releaseRevisionPin!(pin);
  await expect(reopened.listRevisionFiles!({ revisionId })).rejects.toMatchObject({ code: 'SNAPSHOT_EXPIRED' });
  await reopened.close();
});

test('metadata-only open and capture read changed files, and bulk reads load only selected paths', async () => {
  const { input, revisionId } = await fixture();
  const photo = join(input.stateDir, 'objects', createHash('sha256').update(IMAGE).digest('hex'));
  // Keep the object metadata usable while making a content read fail its integrity check.
  await fs.writeFile(photo, new Uint8Array(IMAGE.byteLength));
  const project = await openFileTreeProject(input, { metadataOnly: true });
  expect((await project.getRevision()).revisionId).toBe(revisionId);
  await fs.writeFile(join(input.root, 'index.ts'), 'changed');
  const captured = await project.capture({ metadataOnly: true });
  expect(captured.revisionId).not.toBe(revisionId);
  const read = await project.readRevision({ revisionId: captured.revisionId, paths: ['index.ts'] });
  expect({ ...read.parts }).toEqual({ 'index.ts': 'changed' });
  expect(read.binaries).toEqual([]);
  const empty = await project.readRevision({ revisionId: captured.revisionId, paths: [] });
  expect(empty).toMatchObject({ parts: {}, binaries: [] });
  await expect(project.readRevision({ revisionId: captured.revisionId })).rejects.toMatchObject({ code: 'CORRUPT' });
});

test('rejects reusing a pin for another revision and keeps the original revision retained', async () => {
  const { project, replaceImage, revisionId } = await fixture(1);
  const pinId = 'saved-revision';
  await project.pinRevision!({ revisionId, pinId });
  const { revision } = await replaceImage(REPLACED);

  await expect(project.pinRevision!({ revisionId: revision.revisionId, pinId }))
    .rejects.toMatchObject({ code: 'CONFLICT', message: 'revision pin is already in use' });
  await project.releaseRevisionPin!({ revisionId: revision.revisionId, pinId });
  await replaceImage(Uint8Array.from([0xff]));
  expect(await project.readBytes({ revisionId, relativePath: 'assets/photo.jpg' })).toEqual(IMAGE);
  await project.close();
});

test('target.snapshot() still returns text trees and refuses binary ones', async () => {
  const { project } = await fixture();
  await expect(project.target.snapshot()).rejects.toMatchObject({ code: 'INVALID_CHANGE' });
  const { revision } = await project.applyTurn({ expectedRevision: await project.getRevision(), changes: [
    { op: 'delete', id: 'assets/photo.jpg' },
  ] });
  const snapshot = await project.target.snapshot();
  expect(snapshot.id).toBe(revision.revisionId);
  expect({ ...snapshot.parts }).toEqual({ 'index.ts': '\uFEFFbefore' });
});

// Windows cannot create these names, so there is nothing for its scan to meet.
test.skipIf(process.platform === 'win32')('an asset with an unwritable name is reported and left alone while the project keeps working', async () => {
  const { input, project } = await fixture();
  await fs.writeFile(join(input.root, 'assets/shot 10:30.png'), IMAGE);

  const reopened = await openFileTreeProject(input);
  await reopened.target.replacePart({ id: 'index.ts', content: 'still saves' });

  expect(await reopened.listSkippedFiles()).toEqual([
    { relativePath: 'assets/shot 10:30.png', code: 'INVALID_PATH', message: 'nonportable path segment: shot 10:30.png' },
  ]);
  expect((await reopened.target.listParts()).map(({ id }) => id)).toEqual(['assets/photo.jpg', 'index.ts']);
  expect([...await fs.readFile(join(input.root, 'assets/shot 10:30.png'))]).toEqual([...IMAGE]);
});

test('capture and byte reads reuse verified unchanged objects and notice replacement', async () => {
  const { input, project, revisionId } = await fixture();
  const photo = join(input.stateDir, 'objects', createHash('sha256').update(IMAGE).digest('hex'));
  const request = { revisionId, relativePath: 'assets/photo.jpg' };
  await project.capture();
  const open = vi.mocked(fs.open).mockClear();
  try {
    await project.capture();
    (await project.readBytes(request)).fill(0);
    expect(await project.readBytes(request)).toEqual(IMAGE);
    expect(open.mock.calls.filter(([path]) => path === photo)).toHaveLength(0);
    await fs.writeFile(photo, new Uint8Array(IMAGE.byteLength));
    await expect(project.readBytes(request)).rejects.toMatchObject({ code: 'CORRUPT' });
  } finally { open.mockClear(); }
});

test('concurrent reads count a verified object once in the tree budget', async () => {
  const root = await fs.mkdtemp(join(tmpdir(), 'verified-objects-'));
  roots.push(root);
  const read = verifiedObjects({ maxFiles: 2, maxFileBytes: 1, maxTreeBytes: 2,
    maxDepth: 1, maxChanges: 2, validationTimeoutMs: 1000 });
  const digest = ({ bytes }: { bytes: Uint8Array }) => createHash('sha256').update(bytes).digest('hex');
  async function object(value: number) {
    const bytes = Uint8Array.of(value);
    const hash = digest({ bytes });
    const path = join(root, hash);
    await fs.writeFile(path, bytes);
    return () => read(path, { path, size: 1, hash }, digest);
  }
  const first = await object(1);
  const second = await object(2);
  await Promise.all([first(), first()]);
  await second();
  const open = vi.mocked(fs.open).mockClear();
  try {
    expect(await first()).toEqual(Uint8Array.of(1));
    expect(open).not.toHaveBeenCalled();
  } finally { open.mockClear(); }
});
