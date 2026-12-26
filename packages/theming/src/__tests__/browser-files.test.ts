import { zipSync } from 'fflate';
import { expect, it, vi } from 'vitest';
import { createJiniFallbackCss, createThemeSheet, themeBridgeCss } from '../fallback.js';
import { maxManifestBytes } from '../index.js';
import { readThemeUpload } from '../react/index.js';
import { css, fontBytes, fontPath, themeOptions, uploadWithFont } from './fixtures.js';

const manifest = JSON.stringify(uploadWithFont().manifest);
const encode = (text: string) => new TextEncoder().encode(text);

function folderFile(path: string, content: string | Uint8Array) {
  const file = new File([typeof content === 'string' ? content : Uint8Array.from(content)], path.split('/').at(-1)!);
  return Object.assign(file, { webkitRelativePath: path });
}

it('reads the same package from a picked folder and a zip with one enclosing directory', async () => {
  const files = [
    folderFile('design/manifest.json', manifest), folderFile('design/theme.css', css),
    folderFile(`design/${fontPath}`, fontBytes()),
  ];
  const zipped = zipSync({ 'design/manifest.json': encode(manifest), 'design/theme.css': encode(css), [`design/${fontPath}`]: fontBytes() });
  const expected = { ok: true, value: uploadWithFont() };
  await expect(readThemeUpload(files)).resolves.toEqual(expected);
  await expect(readThemeUpload([new File([Uint8Array.from(zipped)], 'design.zip')])).resolves.toEqual(expected);
});

it('accepts loose files and reports an omitted font only when asked', async () => {
  const themeFiles = [new File([manifest], 'manifest.json'), new File([css], 'theme.css')];
  const looseFont = new File([Uint8Array.from(fontBytes())], fontPath.split('/').at(-1)!);
  await expect(readThemeUpload([...themeFiles, looseFont], { looseFiles: true })).resolves.toEqual({ ok: true, value: uploadWithFont() });
  await expect(readThemeUpload(themeFiles)).resolves.toMatchObject({ ok: false });
  await expect(readThemeUpload(themeFiles, { skipMissingFonts: true })).resolves.toEqual({
    ok: true, missingFonts: [fontPath], value: { manifest: { ...JSON.parse(manifest), fonts: [] }, css, fonts: {} },
  });
});

it('reads only bounded zip entries and rejects oversized manifest or ambiguous duplicates', async () => {
  const entries = { 'manifest.json': encode(manifest), 'theme.css': encode(css), [fontPath]: fontBytes() };
  const fail = { ok: false, error: 'The zip contains duplicate theme files or exceeds the package limits.' };
  const large = zipSync({ ...entries, 'manifest.json': new Uint8Array(maxManifestBytes + 1) });
  const ambiguous = zipSync({ ...entries, 'other/theme.css': encode(css) });
  for (const zip of [large, ambiguous]) {
    await expect(readThemeUpload([new File([Uint8Array.from(zip)], 'design.zip')])).resolves.toEqual(fail);
  }
});

it.each([
  ['folder', 'manifest.json', 'Choose readable theme files.'],
  ['archive', 'theme.zip', 'Choose a readable theme zip file.'],
])('reports an unreadable %s through the upload result', async (_kind, name, error) => {
  const file = new File(['unreadable'], name);
  vi.spyOn(file, 'arrayBuffer').mockRejectedValue(new DOMException('File unavailable', 'NotReadableError'));

  await expect(readThemeUpload([file])).resolves.toEqual({ ok: false, error });
});

it('refuses an archive above the total upload budget', async () => {
  const maxZipBytes = 2_000_000;
  const zip = zipSync({ 'padding.bin': new Uint8Array(maxZipBytes) }, { level: 0 });
  const file = new File([Uint8Array.from(zip)], 'design.zip');
  await expect(readThemeUpload([file], { packageLimits: { maxZipBytes } })).resolves.toEqual({
    ok: false,
    error: 'The theme zip is larger than the package allows.',
  });
});

it('refuses CSS declarations outside the theme token grammar in a picked folder', async () => {
  const files = [
    folderFile('design/manifest.json', manifest),
    folderFile('design/theme.css', ':root { color: red; }'),
    folderFile(`design/${fontPath}`, fontBytes()),
  ];
  await expect(readThemeUpload(files)).resolves.toEqual({
    ok: false,
    error: 'theme.css: Theme CSS may only set custom properties (--tokens) inside :root, ' +
      ':root[data-color-scheme="light"] or :root[data-color-scheme="dark"] blocks. ' +
      'Do not use reserved --jini- tokens, !important or resource functions.',
  });
});

it('puts font imports first, then the unlayered fallback and bridge, then theme rules', () => {
  const light = { bg: '#eee', surface: '#fff', text: '#111', muted: '#555', border: '#777',
    primary: '#111', primaryInk: '#fff', success: '#123', danger: '#456', warning: '#789' };
  const theme = { light, dark: { ...light, bg: '#111' }, radius: '8px',
    fonts: { body: 'sans-serif', heading: 'serif', mono: 'monospace' } };
  const glide = themeOptions.themes[0]!;
  const sheet = createThemeSheet({ theme, css: glide.css }, themeOptions);
  const fallbacks = createJiniFallbackCss(theme);
  expect(sheet.startsWith('@import')).toBe(true);
  expect(fallbacks).toContain(':where(:root)[data-color-scheme="dark"]');
  expect(sheet.indexOf(fallbacks)).toBeLessThan(sheet.indexOf('--font-ui: \'Inter Tight\''));
  expect(sheet).toContain(themeBridgeCss(theme));
  expect(themeBridgeCss(theme)).toContain(':root:root');
  expect(themeBridgeCss(theme)).toContain(fallbacks);
});

it('imports a folder or zip inside a versioned design-system directory', async () => {
  const root = 'Design System 1.2';
  const files = [
    folderFile(`${root}/manifest.json`, manifest), folderFile(`${root}/theme.css`, css),
    folderFile(`${root}/${fontPath}`, fontBytes()),
  ];
  const zip = zipSync({ [`${root}/manifest.json`]: encode(manifest), [`${root}/theme.css`]: encode(css), [`${root}/${fontPath}`]: fontBytes() });
  const expected = { ok: true, value: uploadWithFont() };
  await expect(readThemeUpload(files)).resolves.toEqual(expected);
  await expect(readThemeUpload([new File([Uint8Array.from(zip)], 'design.zip')])).resolves.toEqual(expected);
});

it('fills missing optional admin font and radius tokens', () => {
  const sample = { bg: '#eee', surface: '#fff', text: '#111', muted: '#555', border: '#777',
    primary: '#111', primaryInk: '#fff', success: '#123', danger: '#456', warning: '#789' };
  const theme = { light: sample, dark: sample, fonts: { body: 'sans-serif', heading: 'serif' } };
  const result = createJiniFallbackCss(theme);
  expect(result).toContain('--font-mono: ui-monospace, monospace;');
  expect(result).toContain('--r-sm: 8px;');
  expect(result).not.toContain('undefined');
});

it('refuses a folder or compressed archive whose uncompressed font bytes exceed the package budget', async () => {
  const options = { packageLimits: { maxPackageFontBytes: 300_000, maxPackageTotalFontBytes: 2_400_000 } };
  const data = fontBytes(300_000);
  const entries = Object.fromEntries(Array.from({ length: 9 }, (_, index) => [`fonts/${index}.woff2`, data]));
  const folder = Object.entries(entries).map(([path, bytes]) => folderFile(`theme/${path}`, bytes));
  const zip = zipSync(entries);
  await expect(readThemeUpload(folder, options)).resolves.toEqual({
    ok: false, error: 'Font files can use up to 2400000 bytes per package.',
  });
  await expect(readThemeUpload([new File([Uint8Array.from(zip)], 'theme.zip')], options)).resolves.toEqual({
    ok: false, error: 'The zip contains duplicate theme files or exceeds the package limits.',
  });
});


it('reads larger packages from folders and ZIPs with the same host budgets', async () => {
  const largeManifest = { name: 'Expanded design system', extra: 'é'.repeat(530_000) };
  const entries = { 'manifest.json': encode(JSON.stringify(largeManifest)), 'theme.css': encode(css) };
  const folder = Object.entries(entries).map(([name, bytes]) => folderFile(name, bytes));
  const archive = new File([Uint8Array.from(zipSync(entries))], 'theme.zip');
  const options = { packageLimits: { maxManifestBytes: 2_000_000 } };
  for (const files of [folder, [archive]]) {
    await expect(readThemeUpload(files)).resolves.toMatchObject({ ok: false });
    await expect(readThemeUpload(files, options)).resolves.toEqual({
      ok: true, value: { manifest: largeManifest, css, fonts: {} },
    });
  }
});
