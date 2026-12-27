/**
 * The pictures and frame choices a theme may bring besides its tokens. Theme CSS cannot load
 * anything (no url()), so pictures are listed in manifest.json and checked here as files.
 */
import { imageSizeError } from './package-limits.js';

export type ThemeBackdrop = { light: string; dark: string };
export type ThemeLayout = { navigation?: 'pill' | 'docked'; topbar?: 'separate' | 'integrated' };

export const backdropSchemes = ['light', 'dark'] as const;

const imagePath = /^images\/[A-Za-z0-9][A-Za-z0-9._-]{0,79}\.(?:webp|png|jpg|jpeg)$/;

export function isThemeImagePath(path: string): boolean {
  return imagePath.test(path);
}

const startsWith = (bytes: Uint8Array, signature: readonly number[], offset = 0): boolean =>
  signature.every((value, index) => bytes[offset + index] === value);

const isWebp = (bytes: Uint8Array): boolean =>
  startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)
  && new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(4, true) + 8 === bytes.length;

const imageChecks: Record<string, (bytes: Uint8Array) => boolean> = {
  webp: isWebp,
  png: bytes => startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  jpg: bytes => startsWith(bytes, [0xff, 0xd8, 0xff]),
  jpeg: bytes => startsWith(bytes, [0xff, 0xd8, 0xff]),
};

export function themeImageExtension(path: string): string {
  return path.slice(path.lastIndexOf('.') + 1);
}

/** Checks the file signature that the name promises, without decoding the picture. */
export function isThemeImage(path: string, bytes: Uint8Array, maxBytes: number): boolean {
  if (!isThemeImagePath(path) || bytes.length < 12 || bytes.length > maxBytes) return false;
  return imageChecks[themeImageExtension(path)]!(bytes);
}

/** Why a backdrop picture is refused, or undefined when it can be used. `path` names its type. */
export function imageProblem(path: string, bytes: Uint8Array, maxBytes: number): string | undefined {
  if (bytes.byteLength > maxBytes) return imageSizeError(maxBytes);
  return isThemeImage(path, bytes, maxBytes) ? undefined : 'A backdrop picture does not match its file type.';
}

export function imageMimeType(path: string): string {
  const extension = themeImageExtension(path);
  return 'image/' + (extension === 'jpg' ? 'jpeg' : extension);
}

function backdropPath(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const path = value.startsWith('./') ? value.slice(2) : value;
  return isThemeImagePath(path) ? path : undefined;
}

/** A theme has both pictures or none, so neither colour mode is left without one. */
export function readBackdrop(input: unknown): ThemeBackdrop | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const raw = input as Record<string, unknown>;
  const light = backdropPath(raw.light);
  const dark = backdropPath(raw.dark);
  return light && dark ? { light, dark } : undefined;
}

/** Unknown keys are ignored, so a later frame choice does not make a theme unreadable here. */
export function readLayout(input: unknown): ThemeLayout | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined;
  const { navigation, topbar } = input as Record<string, unknown>;
  if (!layoutValue(navigation, 'pill', 'docked') || !layoutValue(topbar, 'separate', 'integrated')) return undefined;
  return { ...(navigation ? { navigation } : {}), ...(topbar ? { topbar } : {}) };
}

function layoutValue<T extends string>(value: unknown, first: T, second: T): value is T | undefined {
  return value === undefined || value === first || value === second;
}
