import { orFallback, orFallbackSync } from '@jini-ai/core/errors/idioms';
import { unzipSync, zipSync } from 'fflate';
import { decodeUtf8, type ThemeCssOptions } from '../css.js';
import { asRecord, fail, isThemeFontPath, type PackageResult } from '../manifest.js';
import { isThemeImagePath } from '../images.js';
import { checkThemePackage, toBase64, type ExportedTheme, type ThemePackageUpload } from '../package.js';

import { fontCountError, manifestSizeError, resolveThemePackageLimits, totalFontSizeError, type ThemePackageLimits } from '../package-limits.js';

function entryName(path: string): string | undefined {
  // A zip may wrap its package in one directory, as a folder picker does.
  const name = path.replace(/^[^/]+\/(?=(?:manifest\.json|theme\.css|fonts\/|images\/))/, '');
  return name === 'manifest.json' || name === 'theme.css' || isThemeFontPath(name) || isThemeImagePath(name)
    ? name : undefined;
}

// manifest.json, theme.css, and one backdrop picture per colour mode, besides the fonts.
const maxNonFontFiles = 4;

function fileLimit(name: string, { maxManifestBytes, maxThemeCssBytes, maxPackageFontBytes, maxPackageImageBytes }: ThemePackageLimits): number {
  if (name === 'manifest.json') return maxManifestBytes;
  if (isThemeImagePath(name)) return maxPackageImageBytes;
  return name === 'theme.css' ? maxThemeCssBytes : maxPackageFontBytes;
}

function readZip(bytes: Uint8Array, limits: ThemePackageLimits): PackageResult<[string, Uint8Array][]> {
  const names = new Set<string>();
  let invalid = false;
  let fontBytes = 0;
  // Inspect the central directory before inflating, and inflate only the bounded package entries.
  const files = orFallbackSync({
    work: () => unzipSync(bytes, { filter: ({ name: path, originalSize }) => {
      const name = entryName(path);
      if (!name) return false;
      // Check the aggregate of declared font sizes before inflating entries.
      if (isThemeFontPath(name)) fontBytes += originalSize;
      const exceedsFontBudget = fontBytes > limits.maxPackageTotalFontBytes;
      if (names.has(name) || names.size >= limits.maxPackageFonts + maxNonFontFiles || originalSize > fileLimit(name, limits) || exceedsFontBudget) {
        invalid = true;
        return false;
      }
      names.add(name);
      return true;
    } }),
    step: 'read theme archive',
    fallback: undefined,
  });
  if (!files) return fail('Choose a readable theme zip file.');
  if (invalid) return fail('The zip contains duplicate theme files or exceeds the package limits.');
  return { ok: true, value: Object.entries(files) };
}

function fileArray(item: File, name: string): Promise<[string, Uint8Array]> {
  return item.arrayBuffer().then(bytes => [name, new Uint8Array(bytes)]);
}

async function readFolder(files: readonly File[], limits: ThemePackageLimits): Promise<PackageResult<[string, Uint8Array][]>> {
  const wanted = files.flatMap(item => {
    const name = entryName(item.webkitRelativePath || item.name);
    return name ? [{ item, name }] : [];
  });
  if (wanted.length > limits.maxPackageFonts + maxNonFontFiles) return fail(fontCountError(limits.maxPackageFonts));
  if (wanted.some(({ item, name }) => item.size > fileLimit(name, limits))) return fail('The folder exceeds the theme file size limits.');
  // The aggregate budget also applies when picking files without an archive.
  const fontBytes = wanted.reduce((total, { item, name }) => total + (isThemeFontPath(name) ? item.size : 0), 0);
  if (fontBytes > limits.maxPackageTotalFontBytes) return fail(totalFontSizeError(limits.maxPackageTotalFontBytes));
  const entries = await orFallback({
    work: () => Promise.all(wanted.map(({ item, name }) => fileArray(item, name))),
    step: 'read theme folder files',
    fallback: undefined,
  });
  return entries ? { ok: true, value: entries } : fail('Choose readable theme files.');
}

function parseManifest(bytes: Uint8Array): unknown {
  const text = decodeUtf8(bytes);
  if (text === undefined) return undefined;
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { return undefined; }
  return asRecord(parsed);
}

function packageFromEntries(entries: [string, Uint8Array][], options: ThemeCssOptions, limits: ThemePackageLimits): PackageResult<ThemePackageUpload> {
  const names = entries.map(([path]) => entryName(path)!);
  if (new Set(names).size !== names.length) return fail('The package contains duplicate theme files.');
  const files = Object.fromEntries(entries.map(([, data], index) => [names[index]!, data]));
  const raw = files['manifest.json'];
  if (!raw) return fail('A theme needs a manifest.json file.');
  if (raw.length > limits.maxManifestBytes) return fail(manifestSizeError(limits.maxManifestBytes));
  const manifest = parseManifest(raw);
  if (!manifest) return fail('manifest.json must be valid UTF-8 JSON.');
  const checked = checkThemePackage({ manifest, css: files['theme.css'], files }, options);
  if (!checked.ok) return checked;
  const fonts = Object.fromEntries(checked.value.fonts.map(({ file, data }) => [file, toBase64(data)]));
  const images = Object.fromEntries(checked.value.images.map(({ file, data }) => [file, toBase64(data)]));
  return { ok: true, value: { manifest, css: checked.value.css, fonts, ...(checked.value.images.length ? { images } : {}) } };
}

async function readZipFile(zip: File, limits: ThemePackageLimits): Promise<PackageResult<[string, Uint8Array][]>> {
  const bytes = await orFallback({
    work: () => zip.arrayBuffer(),
    step: 'read theme archive file',
    fallback: undefined,
  });
  return bytes ? readZip(new Uint8Array(bytes), limits) : fail('Choose a readable theme zip file.');
}

export async function readThemeUpload(files: readonly File[], options: ThemeCssOptions = {}): Promise<PackageResult<ThemePackageUpload>> {
  const limits = resolveThemePackageLimits(options.packageLimits);
  const zip = files.length === 1 && /\.zip$/i.test(files[0]!.name) ? files[0] : undefined;
  if (zip && zip.size > limits.maxZipBytes) return fail('The theme zip is larger than the package allows.');
  const entries = zip ? await readZipFile(zip, limits) : await readFolder(files, limits);
  return entries.ok ? packageFromEntries(entries.value, options, limits) : entries;
}

const fromBase64 = (value: string): Uint8Array => Uint8Array.from(atob(value), char => char.charCodeAt(0));

export function downloadTheme({ manifest, css, fonts, images = {} }: ExportedTheme): void {
  const encoder = new TextEncoder();
  const entries = { 'manifest.json': encoder.encode(JSON.stringify(manifest, null, 2)), 'theme.css': encoder.encode(css) };
  const files = [
    ...manifest.fonts.map(({ file }) => [file, fromBase64(fonts[file]!)]),
    ...Object.entries(images).map(([file, data]) => [file, fromBase64(data)]),
  ];
  const data = zipSync({ ...entries, ...Object.fromEntries(files) });
  const name = manifest.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'theme';
  downloadThemeFile(new Blob([new Uint8Array(data)]), name + '.zip');
}

export function downloadThemeFile(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  try {
    link.click();
  } finally {
    // Let the browser start the download before dropping its object URL.
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}
