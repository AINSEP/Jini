import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { applyApprovalPolicy } from '@jini-ai/core';
import { createAppearance, createAppearanceFileStore, createAppearanceToolRegistrations } from '../server/index.js';
import { effectiveTokens } from '../package.js';
import { css, fontBytes, memoryStore, themeOptions, uploadWithFont } from './fixtures.js';

it.each(themeOptions.themes)('exports and reimports bundled $id', async (theme) => {
  const service = createAppearance(memoryStore(), themeOptions);
  await service.set({ theme: theme.id });
  const exported = await service.exportActive();
  const result = await service.importTheme({ package: exported });
  expect(result.imported.at(-1)?.name).toBe(theme.manifest.name);
  expect(result.imported.at(-1)?.preview?.light.text).toMatch(/^#[\da-f]{6}$/);
});

it('opens existing settings and legacy font references in place', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'appearance-store-'));
  const id = 'custom-existing';
  const fontDirectory = join(directory, 'appearance-fonts', id);
  const settings = join(directory, 'appearance.json');
  const font = join(fontDirectory, '0.woff2');
  const bytes = fontBytes();
  try {
    await mkdir(fontDirectory, { recursive: true });
    await writeFile(font, bytes);
    await writeFile(settings, JSON.stringify({
      theme: id, imported: [{ id, name: 'Existing', base: 'glide', css,
        fonts: [{ family: 'Fixture', weight: '400', style: 'normal', file: '0.woff2' }] }],
    }));
    const store = await createAppearanceFileStore({ directory });
    const appearance = createAppearance(store, themeOptions);
    expect((await appearance.get()).theme).toBe(id);
    expect((await appearance.fonts({ id })).fonts[0]?.data).toBe(Buffer.from(bytes).toString('base64'));
    await appearance.set({ mode: 'dark' });
    expect(JSON.parse(await readFile(settings, 'utf8'))).toMatchObject({ theme: id, mode: 'dark' });
    expect(await readFile(font)).toEqual(Buffer.from(bytes));
    await appearance.remove({ id });
    await expect(store.read('appearance-fonts/' + id + '/0.woff2')).resolves.toBeUndefined();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it('exports font bytes with owner picks and reimports the result into another store', async () => {
  const upload = uploadWithFont();
  const appearance = createAppearance(memoryStore(), themeOptions);
  await appearance.importTheme({ package: upload });
  await appearance.set({ accent: '#ABCDEF', mode: 'dark' });
  const exported = await appearance.exportActive();
  expect(exported.css).toContain('--highlight: #abcdef;');
  expect(exported.fonts[exported.manifest.fonts[0]!.file]).toBe(Object.values(upload.fonts)[0]);
  const copy = createAppearance(memoryStore(), themeOptions);
  const imported = await copy.importTheme({ package: exported });
  expect(imported.imported[0]?.preview?.light.accent).toBe('#abcdef');
  await expect(copy.fonts({ id: imported.theme })).resolves.toEqual(await appearance.fonts({ id: (await appearance.get()).theme }));
});

it('reports the host font limit and accepts padding at the exact byte boundary', async () => {
  const maxFont = 300_000;
  const appearance = createAppearance(memoryStore(), { ...themeOptions, packageLimits: { maxPackageFontBytes: maxFont } });
  await expect(appearance.importTheme({ package: uploadWithFont('Too large', fontBytes(maxFont + 1)) }))
    .rejects.toMatchObject({ code: 'font-too-large', message: 'Each font file can be up to 300000 bytes.' });
  await expect(appearance.importTheme({ package: uploadWithFont('At limit', fontBytes(maxFont)) })).resolves.toMatchObject({ imported: [{ name: 'At limit' }] });
  const small = await appearance.importTheme({ package: uploadWithFont('Padded', fontBytes(52)) });
  expect((await appearance.fonts({ id: small.theme })).fonts[0]?.data.endsWith('==')).toBe(true);
});

it('rejects damaged stored font headers for both fonts and export', async () => {
  const store = memoryStore();
  const appearance = createAppearance(store, themeOptions);
  const state = await appearance.importTheme({ package: uploadWithFont() });
  const key = [...store.data.keys()].find(key => key.endsWith('.woff2'))!;
  const damaged = fontBytes();
  damaged[15] = 1;
  await store.write(key, damaged);
  await expect(appearance.fonts({ id: state.theme })).rejects.toThrow('A stored font is not a valid WOFF2 file.');
  await expect(appearance.exportActive()).rejects.toThrow('A stored font is not a valid WOFF2 file.');
});

it('deletes fonts before committing the removed theme', async () => {
  const store = memoryStore();
  const appearance = createAppearance(store, themeOptions);
  const state = await appearance.importTheme({ package: uploadWithFont() });
  store.operations.length = 0;
  const result = await appearance.remove({ id: state.theme });
  expect(store.operations).toEqual([expect.stringMatching(/^remove .*\.woff2$/), 'write appearance.json']);
  expect(result.theme).toBe('glide');
  expect(result.imported).toEqual([]);
});

it('caps the incoming manifest before projecting its preview to known fields', async () => {
  const appearance = createAppearance(memoryStore(), { ...themeOptions, packageLimits: { maxManifestBytes: 16_384 } });
  await expect(appearance.importTheme({ package: { manifest: { name: 'Oversize', extra: 'é'.repeat(8_200) }, css } }))
    .rejects.toThrow('manifest.json can be up to 16384 bytes.');
  const swatch = { bg: '#112233', surface: '#112233', text: '#112233', accent: '#112233', border: '#112233', extra: 'drop' };
  const manifest = { name: 'Preview', preview: { light: swatch, dark: swatch, extra: 'drop' } };
  const state = await appearance.importTheme({ package: { manifest, css } });
  const { extra: _extra, ...known } = swatch;
  expect(state.imported[0]?.preview).toEqual({ light: known, dark: known });
});

it('keeps both imports with the same name when their generated ids collide', async () => {
  const uuid = '01020304-0506-4000-8000-000000000000';
  const appearance = createAppearance(memoryStore(), { ...themeOptions, randomId: () => uuid });
  const first = await appearance.importTheme({ name: 'Same', css });
  const second = await appearance.importTheme({ name: 'Same', css });
  expect(second.imported.map(record => record.name)).toEqual(['Same', 'Same']);
  expect(second.imported.map(record => record.id)).toEqual([first.theme, first.theme + '-2']);
});

it('registers the appearance tools and executes the read, set, export and import handlers through their core handler contract', async () => {
  const appearance = createAppearance(memoryStore(), themeOptions);
  const policy = { authorize: vi.fn(() => 'allow' as const) };
  const registrations = createAppearanceToolRegistrations({ appearance, policy });
  expect(registrations.map(tool => tool.descriptor.id)).toEqual(['appearance.get', 'appearance.set', 'appearance.export', 'appearance.import', 'appearance.remove']);
  const invoke = (id: string, input: unknown = {}) => {
    const tool = registrations.find(tool => tool.descriptor.id === id)!;
    expect(tool.policy).toBe(policy);
    const context = { input, signal: AbortSignal.timeout(1000) } as Parameters<typeof tool.handler>[0];
    return tool.handler(context, {});
  };
  await expect(invoke('appearance.get')).resolves.toMatchObject({ theme: 'glide' });
  await expect(invoke('appearance.set', { mode: 'dark' })).resolves.toMatchObject({ mode: 'dark' });
  await invoke('appearance.import', { package: uploadWithFont() });
  await expect(invoke('appearance.export')).resolves.toMatchObject({ fonts: { 'fonts/0.woff2': expect.any(String) } });
});

it('preserves the settings failure when candidate cleanup throws synchronously', async () => {
  const store = memoryStore();
  const write = store.write;
  const failure = Object.assign(new Error('Appearance storage is read-only.'), { code: 'READ_ONLY' });
  store.write = async (key, bytes) => {
    if (key.endsWith('.json')) throw failure;
    await write(key, bytes);
  };
  store.remove = () => { throw new Error('Cleanup failed.'); };

  const appearance = createAppearance(store, themeOptions);
  await expect(appearance.importTheme({ package: uploadWithFont() })).rejects.toBe(failure);
});

it('keeps and resets font and accent per theme through the appearance tool', async () => {
  const store = memoryStore();
  await store.write('appearance.json', new TextEncoder().encode(JSON.stringify({ theme: 'glide', accent: '#112233' })));
  const options = { ...themeOptions, fontChoices: [{ id: 'serif', label: 'Serif', family: 'serif' }] };
  const appearance = createAppearance(store, options);
  expect(await appearance.get()).toMatchObject({ rememberThemeOverrides: true, accent: '#112233' });
  await appearance.set({ theme: 'mono', font: 'serif', accent: '#445566' });
  await expect(appearance.set({ theme: 'glide' })).resolves.toMatchObject({ font: 'theme', accent: '#112233' });
  await appearance.set({ rememberThemeOverrides: false });
  await expect(appearance.set({ theme: 'mono' })).resolves.toMatchObject({ font: 'theme', accent: '#112233' });

  const reopened = createAppearance(store, options);
  await expect(reopened.set({ rememberThemeOverrides: true })).resolves.toMatchObject({ font: 'serif', accent: '#445566' });
  const tool = createAppearanceToolRegistrations({ appearance: reopened, policy: { authorize: () => 'allow' } })
    .find(registration => registration.descriptor.id === 'appearance.set')!;
  const context = { input: { resetThemeOverrides: true } } as Parameters<typeof tool.handler>[0];
  await expect(tool.handler(context, {})).resolves.toMatchObject({ font: 'theme', accent: null });
  await expect(reopened.set({ theme: 'glide' })).resolves.toMatchObject({ accent: '#112233' });
  await expect(reopened.set({ theme: 'mono' })).resolves.toMatchObject({ font: 'theme', accent: null });
});

it('does not leave candidate font files behind when the settings write fails', async () => {
  const store = memoryStore();
  const write = store.write;
  const failure = new Error('Storage is read only for settings.');
  store.write = async (key, bytes) => {
    if (key === 'appearance.json') throw failure;
    return write(key, bytes);
  };
  const appearance = createAppearance(store, themeOptions);
  await expect(appearance.importTheme({ package: uploadWithFont() })).rejects.toBe(failure);
  expect([...store.data.keys()]).toEqual([]);
  expect((await appearance.get()).imported).toEqual([]);
});

it('classifies import and set as local writes and only removal as an approved delete', () => {
  const policy = { authorize: () => 'allow' as const };
  const appearance = createAppearance(memoryStore(), themeOptions);
  const tools = new Map(createAppearanceToolRegistrations({ appearance, policy }).map(tool => [tool.descriptor.id, tool]));
  for (const id of ['appearance.set', 'appearance.import']) {
    expect(tools.get(id)?.descriptor).toMatchObject({ readOnly: false, sideEffects: 'mutates-durable-state' });
    expect(tools.get(id)?.descriptor.requiresConfirmation).not.toBe(true);
    expect(tools.get(id)?.policy).toBe(policy);
  }
  expect([...tools.values()].filter(tool => tool.descriptor.requiresConfirmation).map(tool => tool.descriptor.id))
    .toEqual(['appearance.remove']);
  expect(tools.get('appearance.remove')?.descriptor).toMatchObject({
    readOnly: false, sideEffects: 'deletes-durable-state', requiresConfirmation: true,
    metadata: { approval: { class: 'delete', confirmation: 'policy' } },
  });
});

it('keeps an imported theme and its files until its delete is approved', async () => {
  const store = memoryStore();
  const appearance = createAppearance(store, themeOptions);
  const { theme: id } = await appearance.importTheme({ package: uploadWithFont() });
  const registration = createAppearanceToolRegistrations({ appearance, policy: { authorize: () => 'allow' } })
    .find(tool => tool.descriptor.id === 'appearance.remove')!;
  const input = { id };
  const ctx = {
    input, run: { id: 'theme-removal' }, principal: { id: 'owner' }, signal: AbortSignal.timeout(1000),
  } as Parameters<typeof registration.handler>[0];
  const askHuman = vi.fn()
    .mockResolvedValueOnce({ confirmed: false, reason: 'declined' })
    .mockResolvedValueOnce({ confirmed: true });
  const tool = applyApprovalPolicy({
    registration,
    classify: () => 'delete',
    asks: ({ class: action }) => action === 'delete',
    describe: async ({ ctx, class: action }) => ({ input: ctx.input, action }),
    askHuman,
    notConfirmed: ({ reason }) => ({ status: reason }),
  }, { precondition: 'stateless' });

  expect(tool.descriptor.requiresConfirmation).toBeUndefined();
  store.operations.length = 0;
  await expect(tool.handler(ctx, {})).resolves.toEqual({ status: 'declined' });
  expect(store.operations).toEqual([]);
  expect((await appearance.get()).theme).toBe(id);
  await expect(tool.handler(ctx, {})).resolves.toMatchObject({ theme: 'glide', imported: [] });
  expect(askHuman.mock.calls.map(([request]) => request.description)).toEqual([
    { input, action: 'delete' }, { input, action: 'delete' },
  ]);
  expect(store.operations).toEqual([expect.stringMatching(/^remove .*\.woff2$/), 'write appearance.json']);
});

it('refuses built-in and malformed removal targets without changing the appearance', async () => {
  const store = memoryStore();
  const appearance = createAppearance(store, themeOptions);
  const tool = createAppearanceToolRegistrations({ appearance, policy: { authorize: () => 'allow' } })
    .find(registration => registration.descriptor.id === 'appearance.remove')!;
  const invoke = async (input: unknown) => tool.handler({
    input, signal: AbortSignal.timeout(1000),
  } as Parameters<typeof tool.handler>[0], {});
  await expect(invoke({ id: 'glide' })).rejects.toMatchObject({ code: 'theme-not-found' });
  await expect(invoke({ id: 'custom-example', force: true })).rejects.toMatchObject({ code: 'package-invalid' });
  await expect(invoke({})).rejects.toMatchObject({ code: 'package-invalid' });
  expect(store.operations).toEqual([]);
});

it('applies one saved accent in both schemes and keeps it when the display mode changes', async () => {
  const appearance = createAppearance(memoryStore(), themeOptions);
  await appearance.set({ mode: 'light', accent: '#315CA8' });
  expect((await appearance.set({ mode: 'dark' })).accent).toBe('#315ca8');
  const { css: exportedCss } = await appearance.exportActive();
  expect(effectiveTokens([exportedCss], 'light').get('--highlight')).toBe('#315ca8');
  expect(effectiveTokens([exportedCss], 'dark').get('--highlight')).toBe('#315ca8');
});

it('restores the selected theme’s font bytes when saving its removal fails', async () => {
  const store = memoryStore();
  const service = createAppearance(store, themeOptions);
  const state = await service.importTheme({ package: uploadWithFont() });
  const original = await service.fonts({ id: state.theme });
  const write = store.write;
  const failure = new Error('Could not save the removal.');
  store.write = async (key, bytes) => {
    if (key === 'appearance.json') throw failure;
    return write(key, bytes);
  };

  await expect(service.remove({ id: state.theme })).rejects.toBe(failure);
  expect((await service.get()).theme).toBe(state.theme);
  await expect(service.fonts({ id: state.theme })).resolves.toEqual(original);
});

it('refuses a missing or empty preset list at construction', () => {
  expect(() => Reflect.apply(createAppearance, undefined, [memoryStore()])).toThrow('Provide at least one built-in theme.');
  expect(() => Reflect.apply(createAppearance, undefined, [memoryStore(), { themes: [] }])).toThrow('Provide at least one built-in theme.');
});

it('returns a safe typed refusal an appearance client can display', async () => {
  const service = createAppearance(memoryStore(), themeOptions);
  await expect(service.set({ theme: 'not-an-installed-theme' })).rejects.toMatchObject({
    code: 'theme-not-found',
    message: 'Unknown theme. Use appearance.get to list them.',
  });
});

it('refuses empty font base64 before checking the font header', async () => {
  const service = createAppearance(memoryStore(), themeOptions);
  const upload = uploadWithFont();
  const fonts = Object.fromEntries(Object.keys(upload.fonts).map(key => [key, '']));
  await expect(service.importTheme({ package: { ...upload, fonts } })).rejects.toThrow('A font is not readable base64.');
});

it('accepts manifests above 16 KiB by default and honors each host manifest budget', async () => {
  const input = { package: { manifest: { name: 'Large theme', extra: 'é'.repeat(10_000) }, css } };
  await expect(createAppearance(memoryStore(), themeOptions).importTheme(input))
    .resolves.toMatchObject({ imported: [{ name: 'Large theme' }] });
  const limited = createAppearance(memoryStore(), { ...themeOptions, packageLimits: { maxManifestBytes: 18_000 } });
  await expect(limited.importTheme(input))
    .rejects.toMatchObject({ code: 'package-invalid', message: 'manifest.json can be up to 18000 bytes.' });
  const expanded = createAppearance(memoryStore(), { ...themeOptions, packageLimits: { maxManifestBytes: 2_000_000 } });
  const large = { package: { manifest: { name: 'Larger theme', extra: 'é'.repeat(600_000) }, css } };
  await expect(expanded.importTheme(large)).resolves.toMatchObject({ imported: [{ name: 'Larger theme' }] });
});

it('keeps stored themes over the limit, with long names, other ids and bare font names', async () => {
  const store = memoryStore();
  const fonts = [{ family: 'Brand', weight: '400', style: 'normal', file: '0.woff2' }];
  const imported = Array.from({ length: 22 }, (_, index) =>
    ({ id: `custom-Old_${index}`, name: 'n'.repeat(70), base: 'glide', css, fonts }));
  await store.write('appearance.json', new TextEncoder().encode(JSON.stringify({ imported })));
  const lock = vi.fn(<T,>(run: () => Promise<T>) => run());
  const appearance = createAppearance(store, { ...themeOptions, keepModeUnset: true, lock });
  const saved = () => JSON.parse(new TextDecoder().decode(store.data.get('appearance.json')));

  await appearance.set({ accent: '#abcdef' });
  expect(saved().imported).toHaveLength(22);
  expect(saved().imported[21]).toMatchObject({ id: 'custom-Old_21', name: 'n'.repeat(70), fonts: [{ file: 'fonts/0.woff2' }] });
  expect(saved()).not.toHaveProperty('mode');
  expect(saved()).not.toHaveProperty('modeUnset');
  expect(await appearance.get()).not.toHaveProperty('modeUnset');
  await appearance.migrateMode({ mode: 'dark' });
  await expect(appearance.migrateMode({ mode: 'light' })).resolves.toMatchObject({ mode: 'dark' });
  expect(lock).toHaveBeenCalledTimes(3);
});

it('applies the host theme limit and unique names to new imports only', async () => {
  const appearance = createAppearance(memoryStore(), { ...themeOptions, maxImportedThemes: 2, uniqueThemeNames: true });
  await appearance.importTheme({ name: 'Ocean', css });
  await expect(appearance.importTheme({ name: 'ocean', css })).rejects.toMatchObject({ code: 'theme-name-taken' });
  await appearance.importTheme({ name: 'Forest', css });
  await expect(appearance.importTheme({ name: 'Sand', css })).rejects.toMatchObject({ code: 'theme-limit' });
});

it('merges token patches per theme and scheme, survives restart and clears saved values', async () => {
  const store = memoryStore();
  const first = createAppearance(store, themeOptions);
  await first.set({ themeId: 'glide', mode: 'light', tokens: { '--highlight': '#abcdef', '--shell-opacity': '0.4' } });
  await first.set({ themeId: 'glide', mode: 'dark', tokens: { '--shell-opacity': '0.8' } });
  await first.set({ themeId: 'mono', mode: 'light', tokens: { '--shell-opacity': '0.6' } });
  const service = createAppearance(store, themeOptions);
  await expect(service.set({ themeId: 'glide', mode: 'light', tokens: { '--highlight': null } })).resolves.toMatchObject({
    theme: 'glide', mode: 'system', tokenOverrides: {
      glide: { light: { '--shell-opacity': '0.4' }, dark: { '--shell-opacity': '0.8' } },
      mono: { light: { '--shell-opacity': '0.6' } },
    },
  });
  expect((await service.get()).tokenOverrides?.glide?.light).toEqual({ '--shell-opacity': '0.4' });
  const { css } = await service.exportActive();
  expect(effectiveTokens([css], 'light').get('--shell-opacity')).toBe('0.4');
  expect(effectiveTokens([css], 'dark').get('--shell-opacity')).toBe('0.8');
  await service.set({ themeId: 'glide', tokens: null });
  const remaining = (await service.get()).tokenOverrides;
  expect(Object.keys(remaining ?? {})).toEqual(['mono']);
  expect(remaining?.mono?.light).toEqual({ '--shell-opacity': '0.6' });
});

it('updates and resets theme tokens through appearance.set without a confirmation card', async () => {
  const store = memoryStore();
  const appearance = createAppearance(store, themeOptions);
  const tool = createAppearanceToolRegistrations({ appearance, policy: { authorize: () => 'allow' } })
    .find(registration => registration.descriptor.id === 'appearance.set')!;
  const invoke = async (input: unknown) => tool.handler({
    input, signal: AbortSignal.timeout(1000),
  } as Parameters<typeof tool.handler>[0], {});
  const { theme: id, imported } = await appearance.importTheme({ name: 'Custom', css });

  expect(tool.descriptor.metadata?.approval).toMatchObject({ class: 'edit', confirmation: 'direct' });
  expect(tool.descriptor.requiresConfirmation).not.toBe(true);
  await invoke({ themeId: id, mode: 'light', tokens: { '--r-sm': '14px' } });
  await invoke({ themeId: id, mode: 'dark', tokens: { '--shell-opacity': '40%' } });
  await invoke({ themeId: 'glide', mode: 'dark', tokens: { '--r-sm': '10px' } });
  await expect(invoke({ themeId: id, mode: 'dark', reset: true, tokens: {} })).rejects.toMatchObject({ code: 'package-invalid' });
  await expect(invoke({ themeId: id, mode: 'system', reset: true })).rejects.toMatchObject({ code: 'mode-invalid' });
  await expect(invoke({ themeId: id, mode: 'dark', reset: true })).resolves.toMatchObject({
    theme: id, mode: 'system', imported,
    tokenOverrides: { glide: { dark: { '--r-sm': '10px' } } },
  });
  expect((await createAppearance(store, themeOptions).get()).tokenOverrides).not.toHaveProperty(id);
});

it.each([
  { '--jini-reserved': 'red' },
  { '--highlight': 'red; --fg: black' },
  { '--highlight': 'url(https://example.org/image.png)' },
])('rejects invalid token patches without persisting them', async tokens => {
  const store = memoryStore();
  const service = createAppearance(store, themeOptions);
  await expect(service.set({ themeId: 'glide', mode: 'dark', tokens })).rejects.toMatchObject({ code: 'css-invalid' });
  expect(store.data.size).toBe(0);
});

it('persists both accent colors and exports readable ink per scheme', async () => {
  const store = memoryStore();
  await createAppearance(store, themeOptions).set({ schemeAccents: { light: '#FFFFFF', dark: '#000000' } });
  const service = createAppearance(store, themeOptions);
  expect((await service.get()).accent).toBeNull();
  expect((await service.get()).schemeAccents).toEqual({ light: '#ffffff', dark: '#000000' });
  const { css } = await service.exportActive();
  for (const scheme of ['light', 'dark'] as const) {
    const tokens = effectiveTokens([css], scheme);
    expect(tokens.get('--highlight')).toBe(scheme === 'light' ? '#ffffff' : '#000000');
    expect(tokens.get('--highlight-ink')).toBe(scheme === 'light' ? '#000000' : '#ffffff');
  }
  await expect(service.set({ accent: { light: '#ffffff', dark: 'invalid' } })).rejects.toThrow(/hex/);
});
