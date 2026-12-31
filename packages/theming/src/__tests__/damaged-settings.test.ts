import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createAppearance, createAppearanceFileStore } from '../server/index.js';
import { css, memoryStore, themeOptions } from './fixtures.js';

const damaged: [string, Uint8Array][] = [
  ['cut off', new TextEncoder().encode('{"theme":"mono","imported":[{"id":"custom-a"')],
  ['not an object', new TextEncoder().encode('[1,2]')],
  ['not UTF-8', Uint8Array.of(0x7b, 0xff, 0x7d)],
  ['empty', new Uint8Array()],
];

it.each(damaged)('keeps a copy of a settings file that is %s, and stays usable', async (_name, bytes) => {
  const directory = await mkdtemp(join(tmpdir(), 'appearance-damaged-'));
  try {
    await writeFile(join(directory, 'appearance.json'), bytes);
    const service = createAppearance(await createAppearanceFileStore({ directory }), themeOptions);
    expect((await service.get()).theme).toBe('glide');
    // Reading alone changes nothing.
    expect(await readdir(directory)).toEqual(['appearance.json']);
    const state = await service.set({ mode: 'dark' });
    expect(state.mode).toBe('dark');
    const copies = (await readdir(directory)).filter(name => name !== 'appearance.json');
    expect(copies).toEqual([expect.stringMatching(/^appearance\.damaged-[0-9a-f]{64}\.json$/)]);
    expect(await readFile(join(directory, copies[0]!))).toEqual(Buffer.from(bytes));
    expect(JSON.parse(await readFile(join(directory, 'appearance.json'), 'utf8'))).toMatchObject({ mode: 'dark' });
    expect(Object.keys(state)).not.toContain('damaged');
    expect(await readFile(join(directory, 'appearance.json'), 'utf8')).not.toContain('damaged');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it('keeps each damaged revision and makes no copy of a readable file', async () => {
  const store = memoryStore();
  const service = createAppearance(store, themeOptions);
  await service.importTheme({ name: 'Copy', css });
  await service.set({ mode: 'dark' });
  expect([...store.data.keys()]).toEqual(['appearance.json']);
  for (const text of ['{first', '{second']) {
    await store.write('appearance.json', new TextEncoder().encode(text));
    await service.set({ mode: 'light' });
  }
  const copies = [...store.data.keys()].filter(key => key !== 'appearance.json');
  expect(copies.map(key => new TextDecoder().decode(store.data.get(key))).sort()).toEqual(['{first', '{second']);
});

it('leaves the damaged file in place when the copy cannot be written', async () => {
  const store = memoryStore();
  const original = new TextEncoder().encode('{broken');
  await store.write('appearance.json', original);
  const service = createAppearance({ ...store, write: async () => { throw new Error('disk full'); } }, themeOptions);
  await expect(service.set({ mode: 'dark' })).rejects.toThrow('disk full');
  expect(store.data.get('appearance.json')).toEqual(original);
});

it('reports unreadable settings separately from missing settings until recovery', async () => {
  const store = memoryStore();
  const service = createAppearance(store, themeOptions);
  expect(await service.get()).not.toHaveProperty('settingsError');
  await store.write('appearance.json', new TextEncoder().encode('{broken'));
  expect(await service.get()).toMatchObject({
    settingsError: expect.stringMatching(/appearance\.json.*damaged.*defaults/i),
  });
  expect(await service.set({ mode: 'dark' })).not.toHaveProperty('settingsError');
  expect(await service.get()).not.toHaveProperty('settingsError');
});
