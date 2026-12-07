import { zipSync } from 'fflate';
import { expect, it } from 'vitest';
import { createJiniFallbackCss, createThemeSheet, themeBridgeCss } from '../fallback.js';
import { readThemeUpload } from '../react/files.js';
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

it('reads only bounded zip entries and rejects oversized manifest or ambiguous duplicates', async () => {
  const entries = { 'manifest.json': encode(manifest), 'theme.css': encode(css), [fontPath]: fontBytes() };
  const fail = { ok: false, error: 'The zip contains duplicate design-system files or exceeds the package limits.' };
  const large = zipSync({ ...entries, 'manifest.json': new Uint8Array(16_385) });
  const ambiguous = zipSync({ ...entries, 'other/theme.css': encode(css) });
  for (const zip of [large, ambiguous]) {
    await expect(readThemeUpload([new File([Uint8Array.from(zip)], 'design.zip')])).resolves.toEqual(fail);
  }
});

it('puts font imports first, then unlayered fallbacks, theme rules and the stronger bridge', () => {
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
  expect(sheet.endsWith(themeBridgeCss)).toBe(true);
  expect(themeBridgeCss).toContain(':root:root');
});
