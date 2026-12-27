import { fontCountError, manifestSizeError, maxPackageFontBytes, resolveThemePackageLimits, type ThemePackageLimits } from './package-limits.js';
export { maxManifestBytes, maxPackageFonts, maxPackageFontBytes, maxPackageTotalFontBytes } from './package-limits.js';
import { utf8Bytes } from './css.js';
import { readBackdrop, readLayout, type ThemeBackdrop, type ThemeLayout } from './images.js';

export type Scheme = 'light' | 'dark';
export type Swatch = { bg: string; surface: string; text: string; accent: string; border: string };
export type Preview = Record<Scheme, Swatch>;
export type ThemeFont = { family: string; weight: string; style: 'normal' | 'italic'; file: string };
export type PackageManifest = { name: string; description?: string; schemes: Scheme[]; fonts: ThemeFont[]; preview?: Preview;
  backdrop?: ThemeBackdrop; layout?: ThemeLayout };
export type PackageResult<T> = { ok: true; value: T } | { ok: false; error: string };

const hex = /^#[0-9a-f]{6}$/i;
const familyName = /^[A-Za-z0-9][A-Za-z0-9 _-]{0,59}$/;
const fontPath = /^fonts\/[A-Za-z0-9][A-Za-z0-9._-]{0,79}\.woff2$/;
const fontWeight = /^(?:[1-9]\d{0,2}|1000)(?: (?:[1-9]\d{0,2}|1000))?$/;
export const swatchKeys = ['bg', 'surface', 'text', 'accent', 'border'] as const;

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

export function fail(error: string): { ok: false; error: string } { return { ok: false, error }; }

export function isThemeFontPath(path: string): boolean {
  return fontPath.test(path);
}

export function isThemeFont(font: unknown): font is ThemeFont {
  const item = asRecord(font);
  return item !== undefined && typeof item.family === 'string' && familyName.test(item.family)
    && typeof item.file === 'string' && isThemeFontPath(item.file) && typeof item.weight === 'string' && fontWeight.test(item.weight)
    && (item.style === 'normal' || item.style === 'italic');
}

function readSwatch(input: unknown): Swatch | undefined {
  const raw = asRecord(input);
  if (!raw) return undefined;
  const entries = swatchKeys.map(key => [key, raw[key]] as const);
  if (!entries.every(([, value]) => typeof value === 'string' && hex.test(value))) return undefined;
  return Object.fromEntries(entries) as Swatch;
}

export function readPreview(input: unknown): Preview | undefined {
  const raw = asRecord(input);
  const light = readSwatch(raw?.light);
  const dark = readSwatch(raw?.dark);
  return light && dark ? { light, dark } : undefined;
}

function readFont(entry: unknown): ThemeFont | undefined {
  const item = asRecord(entry);
  const weight = item?.weight ?? '400';
  if (typeof weight !== 'number' && typeof weight !== 'string') return undefined;
  const font = { family: item?.family, file: item?.file, style: item?.style ?? 'normal', weight: String(weight) };
  return isThemeFont(font) ? font : undefined;
}

function readFontList(input: unknown, maxPackageFonts: number): PackageResult<ThemeFont[]> {
  if (input === undefined) return { ok: true, value: [] };
  if (!Array.isArray(input)) return fail('manifest.json fonts must be a list.');
  if (input.length > maxPackageFonts) return fail(fontCountError(maxPackageFonts));
  const fonts = input.map(readFont);
  if (!fonts.every((font): font is ThemeFont => !!font)) {
    return fail('Each font needs a family, a file such as fonts/brand.woff2, a weight such as 400 or "100 900", and normal or italic style.');
  }
  return { ok: true, value: fonts };
}

function manifestSize(raw: object): number | undefined {
  let json: string;
  try { json = JSON.stringify(raw); } catch (error) {
    // Cyclic data and non-JSON values such as bigint are input failures, not diagnostics.
    if (error instanceof TypeError) return undefined;
    throw error;
  }
  return utf8Bytes(json);
}

function manifestDescription(input: unknown): string | undefined {
  if (typeof input !== 'string' || input.length > 200) return undefined;
  return input.trim();
}

export function readManifest(input: unknown, limits = resolveThemePackageLimits()): PackageResult<PackageManifest> {
  const raw = asRecord(input);
  if (!raw) return fail('manifest.json must be a JSON object with at least a name.');
  const size = manifestSize(raw);
  if (size === undefined) return fail('manifest.json must contain valid JSON.');
  if (size > limits.maxManifestBytes) return fail(manifestSizeError(limits.maxManifestBytes));
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (!name.length || name.length > 60) return fail('manifest.json needs a name of 1 to 60 characters.');
  return manifestDetails(raw, name, limits);
}

function manifestDetails(raw: Record<string, unknown>, name: string, limits: ThemePackageLimits): PackageResult<PackageManifest> {
  if (!validSchemes(raw.schemes)) return fail('manifest.json schemes must include light and dark.');
  const description = manifestDescription(raw.description);
  if (raw.description !== undefined && description === undefined) return fail('manifest.json description must be text of up to 200 characters.');
  return finishManifest({ raw, name, description }, limits);
}

function validSchemes(value: unknown): boolean {
  if (value === undefined) return true;
  return Array.isArray(value) && value.includes('light') && value.includes('dark');
}

function finishManifest({ raw, name, description }: {
  raw: Record<string, unknown>; name: string; description: string | undefined;
}, limits: ThemePackageLimits): PackageResult<PackageManifest> {
  const preview = readPreview(raw.preview);
  if (raw.preview !== undefined && !preview) return fail('manifest.json preview needs light and dark colours (bg, surface, text, accent, border) as #rrggbb.');
  const fonts = readFontList(raw.fonts, limits.maxPackageFonts);
  if (!fonts.ok) return fonts;
  const look = manifestLook(raw);
  if (!look.ok) return look;
  return { ok: true, value: { name, schemes: ['light', 'dark'], fonts: fonts.value,
    ...(description ? { description } : {}), ...(preview ? { preview } : {}), ...look.value } };
}

function manifestLook(raw: Record<string, unknown>): PackageResult<Pick<PackageManifest, 'backdrop' | 'layout'>> {
  const backdrop = readBackdrop(raw.backdrop);
  if (raw.backdrop !== undefined && !backdrop) {
    return fail('manifest.json backdrop needs light and dark pictures, each a .webp, .png or .jpg file such as images/day.webp.');
  }
  const layout = readLayout(raw.layout);
  if (raw.layout !== undefined && !layout) return fail('manifest.json layout can set navigation to "pill" or "docked" and topbar to "separate" or "integrated".');
  return { ok: true, value: { ...(backdrop ? { backdrop } : {}), ...(layout && Object.keys(layout).length ? { layout } : {}) } };
}

const WOFF2_HEADER_BYTES = 48;

// Header checks are cheap and apply to both upload and storage reads, before any use of the bytes.
/** Checks the WOFF2 envelope without decompressing or interpreting font tables. */
export function isWoff2(bytes: Uint8Array, maxBytes = maxPackageFontBytes): boolean {
  if (bytes.length < WOFF2_HEADER_BYTES || bytes.length > maxBytes) return false;
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // Verify signature and length before interpreting table offsets.
  if (!hasWoff2Header(header)) return false;
  return hasWoff2Tables(header);
}

function hasWoff2Header(header: DataView): boolean {
  return header.getUint32(0) === 0x774f4632 && header.getUint32(8) === header.byteLength && header.getUint16(14) === 0;
}

function hasWoff2Tables(header: DataView): boolean {
  const tables = header.getUint16(12);
  const compressedBytes = header.getUint32(20);
  // Every table directory entry needs at least a flags byte and a one-byte length.
  const earliestCompressedEnd = WOFF2_HEADER_BYTES + 2 * tables + compressedBytes;
  return tables > 0 && compressedBytes > 0 && earliestCompressedEnd <= header.byteLength
    && header.getUint32(16) >= 12 + 16 * tables
    && hasValidWoff2OptionalBlocks(header, earliestCompressedEnd);
}

function hasValidWoff2OptionalBlocks(header: DataView, earliestCompressedEnd: number): boolean {
  const metadataOffset = header.getUint32(28);
  const metadataLength = header.getUint32(32);
  const metadataOriginalLength = header.getUint32(36);
  const privateOffset = header.getUint32(40);
  const privateLength = header.getUint32(44);
  // An absent block has zero for every associated field.
  const metadataEnd = metadataOffset + metadataLength;
  const validMetadata = metadataOffset === 0
    ? metadataLength === 0 && metadataOriginalLength === 0
    : metadataOffset >= earliestCompressedEnd && metadataLength > 0 && metadataOriginalLength > 0
      && metadataEnd <= header.byteLength;
  return validMetadata && isValidWoff2PrivateBlock(header.byteLength, Math.max(earliestCompressedEnd, metadataEnd), privateOffset, privateLength);
}

function isValidWoff2PrivateBlock(fileLength: number, minimumOffset: number, offset: number, length: number): boolean {
  return offset === 0 ? length === 0 : offset >= minimumOffset && length > 0 && offset + length <= fileLength;
}
