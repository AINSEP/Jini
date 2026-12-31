import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { createAppearance, createAppearanceFileStore } from '../server/index.js';
import { themeOptions, uploadWithFont } from './fixtures.js';

const id = 'custom-test';
const settings = 'appearance.json';
const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true });
});

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'appearance-'));
  directories.push(directory);
  const store = await createAppearanceFileStore({ directory });
  const service = createAppearance(store, { ...themeOptions, randomId: () => 'test' });
  return { directory, store, service };
}

it.each(['appearance-fonts', 'appearance-images'])('leaves orphan folders under %s alone', async folder => {
  const { service, directory } = await fixture();
  const orphan = join(directory, folder, id);
  await mkdir(orphan, { recursive: true });
  expect((await service.importTheme({ package: uploadWithFont() })).theme).toBe(id + '-2');
  expect(await readdir(orphan)).toEqual([]);
});

it('leaves no candidate folder or staging files when settings cannot be committed', async () => {
  const { directory, store, service } = await fixture();
  const write = store.write.bind(store);
  store.write = async (key, bytes) => {
    if (key === settings) throw new Error('save failed');
    await write(key, bytes);
  };
  await expect(service.importTheme({ package: uploadWithFont() })).rejects.toThrow('save failed');
  expect((await readdir(directory, { recursive: true })).filter(path => path !== 'appearance-fonts')).toEqual([]);
});

it('retains settings and font bytes when removal fails', async () => {
  const { store, service } = await fixture();
  await service.importTheme({ package: uploadWithFont() });
  const before = await store.read(settings);
  store.remove = async () => { throw new Error('delete failed'); };
  await expect(service.remove({ id })).rejects.toThrow('delete failed');
  expect(await store.read(settings)).toEqual(before);
  expect((await service.fonts({ id })).fonts).toHaveLength(1);
});

it('keeps pending assets out of the live folder and cleans up a failed batch', async () => {
  const { store, directory } = await fixture();
  const key = 'appearance-fonts/' + id + '/0.woff2';
  await expect(store.publishTheme!(id, async stage => {
    await stage.write(key, new Uint8Array([1]));
    expect(await store.read(key)).toBeUndefined();
    throw new Error('second write failed');
  })).rejects.toThrow('second write failed');
  expect(await readdir(directory)).toEqual([]);
});

it('publishes fonts and pictures in a single directory entry', async () => {
  const { store, directory } = await fixture();
  const font = 'appearance-fonts/' + id + '/0.woff2';
  const image = 'appearance-images/' + id + '/night.png';
  const rollback = await store.publishTheme!(id, async stage => {
    await stage.write(font, Uint8Array.of(1));
    await stage.write(image, Uint8Array.of(2));
  });
  expect.soft(await readdir(directory)).toHaveLength(1);
  const reopened = await createAppearanceFileStore({ directory });
  expect(Array.from((await reopened.read(font))!)).toEqual([1]);
  expect(Array.from((await reopened.read(image))!)).toEqual([2]);
  expect(await reopened.hasThemeFiles!(id)).toBe(true);
  await rollback();
  expect(await readdir(directory)).toEqual([]);
});
