import { fontCountError, fontSizeError, imageSizeError, totalFontSizeError, type ThemePackageLimits } from '../package-limits.js';
import { decodeStrictBase64 } from '@jini-ai/core/contracts/site/strict-base64';
import { asRecord, isWoff2 } from '../manifest.js';
import { toBase64 } from '../package.js';
import type { ImportedTheme } from '../appearance.js';
import { isThemeImage } from '../images.js';
import { awaitThemeReads, fontKey, imageKey, refuse, type AppearanceStore } from './storage.js';

function decodeFont(input: unknown, maxPackageFontBytes: number): Uint8Array {
  if (typeof input !== 'string') return refuse('A font is not readable base64.', 'font-invalid');
  const padding = input.endsWith('==') ? 2 : Number(input.endsWith('='));
  if (Math.floor(input.length * 3 / 4) - padding > maxPackageFontBytes) return refuse(fontSizeError(maxPackageFontBytes), 'font-too-large');
  return decodeStrictBase64({ value: input }) ?? refuse('A font is not readable base64.', 'font-invalid');
}

export function decodeFonts(input: unknown, { maxPackageFonts, maxPackageFontBytes, maxPackageTotalFontBytes }: ThemePackageLimits): Record<string, Uint8Array> {
  if (input === undefined) return {};
  const raw = asRecord(input);
  if (!raw) return refuse('Package fonts must be a map of file names to base64.');
  const paths = Object.keys(raw);
  if (paths.length > maxPackageFonts) return refuse(fontCountError(maxPackageFonts));
  const entries = paths.map(path => [path, decodeFont(raw[path], maxPackageFontBytes)] as const);
  const bytes = entries.reduce((total, [, data]) => total + data.byteLength, 0);
  if (bytes > maxPackageTotalFontBytes) return refuse(totalFontSizeError(maxPackageTotalFontBytes), 'font-too-large');
  return Object.fromEntries(entries);
}

export async function readFonts(store: AppearanceStore, theme: ImportedTheme): Promise<Record<string, string>> {
  const entries = await awaitThemeReads((theme.fonts ?? []).map(async font => {
    const data = await store.read(fontKey(theme.id, font.file));
    // Stored fonts already passed the importing host’s size policy. Recheck the envelope.
    if (!data || !isWoff2(data, data.byteLength)) return refuse('A stored font is not a valid WOFF2 file.', 'stored-font-invalid');
    return [font.file, toBase64(data)] as const;
  }));
  return Object.fromEntries(entries);
}

function decodeImage(input: unknown, maxBytes: number): Uint8Array {
  if (typeof input !== 'string') return refuse('A backdrop picture is not readable base64.', 'image-invalid');
  const padding = input.endsWith('==') ? 2 : Number(input.endsWith('='));
  if (Math.floor(input.length * 3 / 4) - padding > maxBytes) return refuse(imageSizeError(maxBytes), 'image-too-large');
  return decodeStrictBase64({ value: input }) ?? refuse('A backdrop picture is not readable base64.', 'image-invalid');
}

export function decodeImages(input: unknown, { maxPackageImageBytes }: ThemePackageLimits): Record<string, Uint8Array> {
  if (input === undefined) return {};
  const raw = asRecord(input);
  if (!raw) return refuse('Package images must be a map of file names to base64.');
  const paths = Object.keys(raw);
  if (paths.length > 2) return refuse('A theme can bring up to 2 backdrop pictures.');
  return Object.fromEntries(paths.map(path => [path, decodeImage(raw[path], maxPackageImageBytes)] as const));
}

/** The stored pictures of an imported theme, by package path, rechecked before they are used. */
export async function readImages(store: AppearanceStore, theme: ImportedTheme): Promise<Record<string, Uint8Array>> {
  const paths = new Set(theme.backdrop ? [theme.backdrop.light, theme.backdrop.dark] : []);
  const entries = await awaitThemeReads([...paths].map(async path => {
    const data = await store.read(imageKey(theme.id, path));
    if (!data || !isThemeImage(path, data, data.byteLength)) return refuse('A stored backdrop picture is damaged or missing.', 'stored-image-invalid');
    return [path, data] as const;
  }));
  return Object.fromEntries(entries);
}
