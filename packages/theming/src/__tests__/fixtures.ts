import { readFileSync } from 'node:fs';
import type { BuiltInTheme } from '../appearance.js';

export const allowedFontImports = ['https://fonts.googleapis.com/css2'];
export const themeOptions = { allowedFontImports, themes: [readTheme('glide'), readTheme('mono'), readTheme('classic')] as const };
export const fontPath = 'fonts/brand.woff2';
export const css = `:root {
  --font-ui: system-ui; --bg: #ffffff; --surface: #ffffff; --fg: #000000;
  --muted: #676767; --border: #777777; --primary: #111111; --primary-ink: #ffffff;
  --highlight: #112233; --highlight-ink: #ffffff;
}
:root[data-color-scheme="dark"] { --bg: #ffffff; }`;

function readTheme(id: string): BuiltInTheme {
  // Keep these host-supplied samples local so the tests do not need sibling packages.
  const url = new URL(`./fixtures/themes/${id}/`, import.meta.url);
  return {
    id,
    manifest: JSON.parse(readFileSync(new URL('manifest.json', url), 'utf8')),
    css: readFileSync(new URL('theme.css', url), 'utf8'),
  };
}

export function fontBytes(length = 52) {
  const data = new Uint8Array(length);
  data.set([0x77, 0x4f, 0x46, 0x32]);
  const header = new DataView(data.buffer);
  header.setUint32(8, length);
  header.setUint32(4, 0x00010000);
  header.setUint16(12, 1);
  header.setUint32(16, 32);
  header.setUint32(20, length - 50);
  data.set([0, 4], 48);
  return data;
}

export function uploadWithFont(name = 'Custom', data = fontBytes()) {
  return { manifest: { name, fonts: [{ file: fontPath, family: 'Brand', style: 'normal', weight: '400' }] },
    css, fonts: { [fontPath]: Buffer.from(data).toString('base64') } };
}

export function memoryStore() {
  const data = new Map<string, Uint8Array>();
  const operations: string[] = [];
  return {
    data, operations,
    async read(key: string) { return data.get(key)?.slice(); },
    async write(key: string, content: Uint8Array) { data.set(key, content.slice()); operations.push('write ' + key); },
    async remove(key: string) { data.delete(key); operations.push('remove ' + key); },
  };
}
