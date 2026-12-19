import fs from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { stageCliImages, type CliImage } from '../cli-attachments.js';

const jpeg: CliImage = { mimeType: 'image/jpeg', bytes: Uint8Array.of(255, 216, 255) };
const png: CliImage = { mimeType: 'image/png', bytes: Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10) };
const webp: CliImage = { mimeType: 'image/webp', bytes: Buffer.from('RIFF1234WEBP') };
let root: string;

beforeEach(async () => {
  root = await fs.mkdtemp(join(process.cwd(), '.cli-images-'));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});

it('snapshots admitted views before yielding and generates private indexed files', async () => {
  const bytes = Buffer.from([1, ...png.bytes, 2]).subarray(1, 9);
  const images = [{ ...png, bytes }, jpeg, webp];
  const pending = stageCliImages({ root, images });
  bytes.fill(0);
  images.reverse();
  const staged = await pending;
  expect(staged.paths).toEqual(['0.png', '1.jpg', '2.webp'].map(name => join(staged.root, name)));
  expect(await Promise.all(staged.paths.map(path => fs.readFile(path))))
    .toEqual([png, jpeg, webp].map(image => Buffer.from(image.bytes)));
  if (process.platform !== 'win32') {
    expect((await fs.stat(staged.root)).mode & 0o777).toBe(0o700);
    for (const path of staged.paths) expect((await fs.stat(path)).mode & 0o777).toBe(0o400);
  }
  await staged.close();
  expect(await fs.readdir(root)).toEqual([]);
});

it('isolates simultaneous runs, including document-only directories', async () => {
  const [a, b] = await Promise.all([[], [jpeg]].map(images => stageCliImages({ root, images })));
  expect(a!.root).not.toBe(b!.root);
  expect(a!.paths).toEqual([]);
  await fs.writeFile(join(a!.root, 'document'), 'fixture');
  await a!.close();
  expect(await fs.readdir(b!.root)).toEqual(['0.jpg']);
  await b!.close();
  expect(await fs.readdir(root)).toEqual([]);
});

it('accepts exact caps and rejects each one-over before touching disk', async () => {
  const images = [jpeg, jpeg];
  const limits = { maxFiles: 2, maxFileBytes: 3, maxTotalBytes: 6 };
  await (await stageCliImages({ root, images }, limits)).close();
  await (await stageCliImages({ root, images: [...images, ...images] })).close();
  const check = vi.spyOn(fs, 'lstat');
  for (const key of Object.keys(limits) as (keyof typeof limits)[]) {
    for (const value of [limits[key] - 1, 0, -1, NaN, Infinity, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      await expect(stageCliImages({ root, images }, { [key]: value })).rejects.toThrow(/limit/);
    }
  }
  await expect(stageCliImages({ root, images: Array(5).fill(jpeg) })).rejects.toThrow(/limit/);
  const large = { ...jpeg, bytes: new Uint8Array(25 * 1024 * 1024 + 1) };
  large.bytes.set(jpeg.bytes);
  await expect(stageCliImages({ root, images: [large] })).rejects.toThrow(/file byte limit/);
  await expect(stageCliImages({ root, images: Array(4).fill(large) },
    { maxFileBytes: large.bytes.length })).rejects.toThrow(/total byte limit/);
  expect(check).not.toHaveBeenCalled();
});

it('rejects empty, mismatched and unsupported images before staging', async () => {
  const create = vi.spyOn(fs, 'mkdtemp');
  for (const image of [{ ...jpeg, bytes: new Uint8Array() }, { ...png, bytes: jpeg.bytes },
    { ...jpeg, bytes: webp.bytes }, { ...webp, bytes: png.bytes }, { ...jpeg, mimeType: '../bad' }]) {
    await expect(stageCliImages({ root, images: [jpeg, image as CliImage] })).rejects.toThrow(/image/i);
  }
  expect(create).not.toHaveBeenCalled();
});

it('rejects relative roots and final symlinks even with a trailing slash', async () => {
  await expect(stageCliImages({ root: '.', images: [] })).rejects.toThrow(/absolute/);
  const link = join(root, 'link');
  await fs.symlink(root, link, 'junction');
  await expect(stageCliImages({ root: link + '/', images: [] })).rejects.toThrow(/private/);
});

it.skipIf(process.platform === 'win32')('rejects exposed roots and replaceable ancestors', async () => {
  const child = join(root, 'private');
  await fs.mkdir(child, { mode: 0o700 });
  await fs.chmod(root, 0o755);
  await expect(stageCliImages({ root, images: [] })).rejects.toThrow(/private/);
  await fs.chmod(root, 0o777);
  await expect(stageCliImages({ root: child, images: [] })).rejects.toThrow(/ancestor/);
});

it('rejects pre-abort and cleans up aborts after a partial batch or the final write', async () => {
  await expect(stageCliImages({ root, images: [] }, { signal: AbortSignal.abort() }))
    .rejects.toMatchObject({ name: 'AbortError' });
  const write = fs.writeFile;
  for (const images of [[jpeg, png], [jpeg]]) {
    const controller = new AbortController();
    vi.spyOn(fs, 'writeFile').mockImplementationOnce(async (...args) => {
      await write(...args);
      controller.abort();
    });
    await expect(stageCliImages({ root, images }, { signal: controller.signal }))
      .rejects.toMatchObject({ name: 'AbortError' });
    expect(await fs.readdir(root)).toEqual([]);
  }
});

it('never overwrites an existing file and cleans up on failure', async () => {
  const write = fs.writeFile;
  vi.spyOn(fs, 'writeFile').mockImplementationOnce(async (...args) => {
    await write(args[0], 'collision');
    await write(...args);
  });
  await expect(stageCliImages({ root, images: [jpeg] })).rejects.toMatchObject({ code: 'EEXIST' });
  expect(await fs.readdir(root)).toEqual([]);
});

it('coalesces close, reports safe cleanup errors and retries only until successful', async () => {
  const staged = await stageCliImages({ root, images: [jpeg] });
  const remove = vi.spyOn(fs, 'rm').mockRejectedValueOnce(new Error('sensitive path'));
  const first = staged.close();
  expect(staged.close()).toBe(first);
  await expect(first).rejects.toThrow(/^CLI image cleanup failed$/);
  await staged.close();
  await staged.close();
  expect(remove).toHaveBeenCalledTimes(2);
  expect(await fs.readdir(root)).toEqual([]);
});

it('preserves the write cause when cleanup also fails without reporting private paths', async () => {
  const cause = new Error('write failed');
  vi.spyOn(fs, 'writeFile').mockRejectedValueOnce(cause);
  vi.spyOn(fs, 'rm').mockRejectedValueOnce(new Error('sensitive path'));
  await expect(stageCliImages({ root, images: [jpeg] })).rejects.toMatchObject({
    message: 'CLI image staging and cleanup failed', cause,
  });
});

it('passes cancellation to a write and removes an interrupted file', async () => {
  const controller = new AbortController();
  const write = fs.writeFile;
  vi.spyOn(fs, 'writeFile').mockImplementationOnce(async (path, _data, options) => {
    await write(path, jpeg.bytes.subarray(0, 1), options);
    controller.abort();
    await write(path, jpeg.bytes, options);
  });
  await expect(stageCliImages({ root, images: [jpeg] }, { signal: controller.signal }))
    .rejects.toMatchObject({ name: 'AbortError' });
  expect(await fs.readdir(root)).toEqual([]);
});

it('removes staged files on late abort and joins cleanup from close', async () => {
  const controller = new AbortController();
  const staged = await stageCliImages({ root, images: [webp] }, { signal: controller.signal });
  const remove = vi.spyOn(fs, 'rm');
  controller.abort();
  expect(remove).toHaveBeenCalledTimes(1);
  await staged.close();
  expect(remove).toHaveBeenCalledTimes(1);
  expect(await fs.readdir(root)).toEqual([]);
});

it('retains an abort cleanup failure for the owner and permits retry', async () => {
  const controller = new AbortController();
  const staged = await stageCliImages({ root, images: [] }, { signal: controller.signal });
  vi.spyOn(fs, 'rm').mockRejectedValueOnce(new Error('sensitive path'));
  controller.abort();
  expect(await fs.readdir(root)).toHaveLength(1);
  await expect(staged.close()).rejects.toThrow(/^CLI image cleanup failed$/);
  await staged.close();
  expect(await fs.readdir(root)).toEqual([]);
});

it('checks the actual snapshot even when a view shadows byteLength', async () => {
  const bytes = Object.defineProperty(jpeg.bytes.slice(), 'byteLength', { value: 1 });
  await expect(stageCliImages({ root, images: [{ ...jpeg, bytes }] }, { maxFileBytes: 2 }))
    .rejects.toThrow(/byte limit/);
  expect(await fs.readdir(root)).toEqual([]);
});

it('joins a failing in-flight abort cleanup without reporting it twice', async () => {
  const controller = new AbortController();
  const staged = await stageCliImages({ root, images: [] }, { signal: controller.signal });
  const remove = vi.spyOn(fs, 'rm').mockRejectedValueOnce(new Error('sensitive path'));
  controller.abort();
  const first = staged.close();
  expect(staged.close()).toBe(first);
  await expect(first).rejects.toThrow(/^CLI image cleanup failed$/);
  await staged.close();
  expect(remove).toHaveBeenCalledTimes(2);
  expect(await fs.readdir(root)).toEqual([]);
});

it('accepts four 25 MiB files at the default total and rejects one extra byte', async () => {
  const bytes = new Uint8Array(25 * 1024 * 1024 + 1);
  bytes.set(jpeg.bytes);
  const exact = { ...jpeg, bytes: bytes.subarray(0, -1) };
  const staged = await stageCliImages({ root, images: [exact, exact, exact, exact] });
  expect(staged.paths).toHaveLength(4);
  for (const path of staged.paths) expect((await fs.stat(path)).size).toBe(25 * 1024 * 1024);
  await staged.close();
  await expect(stageCliImages({ root, images: [exact, exact, exact, { ...jpeg, bytes }] },
    { maxFileBytes: bytes.length })).rejects.toThrow(/total byte limit/);
  expect(await fs.readdir(root)).toEqual([]);
});
