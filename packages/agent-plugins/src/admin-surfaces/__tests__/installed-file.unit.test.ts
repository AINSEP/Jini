import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { readAdminSurfaceFile, type LoadedAdminSurface } from '../contribution.js';
import { readInstalledAdminSurfaceFile as read } from '../node.js';

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof fs>();
  return { ...actual, realpath: vi.fn(actual.realpath), open: vi.fn(actual.open) };
});

let dir: string;
let root: string;
let surface: LoadedAdminSurface;
const missing = { ok: false, reason: 'not-found' };
const large = { ok: false, reason: 'too-large' };
const entry = { path: 'index.html', maxBytes: 4 };

beforeEach(async () => {
  dir = await fs.mkdtemp(join(tmpdir(), 'surface-'));
  root = join(dir, 'plugins', 'one');
  await fs.mkdir(join(root, 'assets'), { recursive: true });
  await fs.writeFile(join(root, entry.path), 'text');
  surface = {
    plugin: { pluginId: 'one', packageRoot: root },
    descriptor: { id: 'sample', title: 'Sample', entry: entry.path, files: ['assets/a.js'], csp: {}, actions: [] },
  };
  vi.clearAllMocks();
});
afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });

test('rejects undeclared files and bad limits without disk I/O', async () => {
  expect(await read({ surface, path: 'private', maxBytes: 1 })).toEqual({ ok: false, reason: 'not-declared' });
  await expect(read({ surface, ...entry, maxBytes: -1 })).rejects.toThrow(RangeError);
  expect(fs.realpath).not.toHaveBeenCalled();
  expect(fs.open).not.toHaveBeenCalled();
});

test('entry and script preserve the shared headers through a legal parent alias', async () => {
  await fs.symlink(join(dir, 'plugins'), join(dir, 'alias'));
  await fs.writeFile(join(root, 'assets/a.js'), 'text');
  const alias = { ...surface, plugin: { pluginId: 'one', packageRoot: join(dir, 'alias', 'one') } };
  for (const path of [entry.path, 'assets/a.js']) {
    const expected = await readAdminSurfaceFile({ surface, path, readFile: async () => 'text' });
    expect(await read({ surface: alias, path, maxBytes: 4 })).toEqual(expected);
  }
});

test('refuses virtual, relative and replaced roots', async () => {
  for (const packageRoot of ['', 'one']) {
    expect(await read({ surface: { ...surface, plugin: { pluginId: 'one', packageRoot } }, ...entry })).toEqual(missing);
  }
  await fs.rename(root, join(dir, 'other'));
  await fs.symlink(join(dir, 'other'), root);
  expect(await read({ surface, ...entry })).toEqual(missing);
});

test('refuses escaping leaves, internal directory links, missing files and directories', async () => {
  const path = 'assets/a.js';
  expect(await read({ surface, path, maxBytes: 4 })).toEqual(missing);
  await fs.writeFile(join(dir, 'outside'), 'data');
  await fs.symlink(join(dir, 'outside'), join(root, path));
  expect(await read({ surface, path, maxBytes: 4 })).toEqual(missing);
  await fs.unlink(join(root, path));
  await fs.mkdir(join(root, path));
  expect(await read({ surface, path, maxBytes: 4 })).toEqual(missing);
  await fs.rename(join(root, 'assets'), join(root, 'inner'));
  await fs.symlink(join(root, 'inner'), join(root, 'assets'));
  await fs.rmdir(join(root, 'inner/a.js'));
  await fs.writeFile(join(root, 'inner/a.js'), 'data');
  expect(await read({ surface, path, maxBytes: 4 })).toEqual(missing);
});

test('refuses oversized bytes and invalid UTF-8', async () => {
  expect(await read({ surface, ...entry, maxBytes: 3 })).toEqual(large);
  await fs.writeFile(join(root, entry.path), Uint8Array.of(0xff));
  expect(await read({ surface, ...entry })).toEqual(missing);
});

test('growth after stat is bounded and the descriptor closes on refusal', async () => {
  const handle = await vi.importActual<typeof fs>('node:fs/promises').then(native => native.open(join(root, entry.path), 'r'));
  const initial = await handle.stat({ bigint: true });
  vi.spyOn(handle, 'stat').mockResolvedValueOnce(initial);
  vi.mocked(fs.open).mockImplementationOnce(async () => {
    await fs.appendFile(join(root, entry.path), 'extra');
    return handle;
  });
  expect(await read({ surface, ...entry })).toEqual(large);
  expect(handle.fd).toBe(-1);
});

test('another descriptor with the same size is refused and operational errors are sanitized', async () => {
  const native = await vi.importActual<typeof fs>('node:fs/promises');
  await fs.writeFile(join(dir, 'other'), 'fake');
  const handle = await native.open(join(dir, 'other'), 'r');
  vi.mocked(fs.open).mockResolvedValueOnce(handle);
  expect(await read({ surface, ...entry })).toEqual(missing);
  expect(handle.fd).toBe(-1);
  vi.mocked(fs.open).mockRejectedValueOnce(Object.assign(new Error(root), { code: 'EIO' }));
  await expect(read({ surface, ...entry })).rejects.toThrow(/^Installed surface read failed$/);
});
