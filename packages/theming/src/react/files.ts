import { orFallbackSync } from '@jini-ai/core/errors/idioms';
import { unzipSync, zipSync } from 'fflate';
import { maxThemeCssBytes, decodeUtf8, type ThemeCssOptions } from '../css.js';
import { asRecord, fail, isThemeFontPath, maxManifestBytes, maxPackageFontBytes, maxPackageFonts, maxPackageTotalFontBytes, totalFontSizeError, type PackageResult } from '../manifest.js';
import { checkThemePackage, toBase64, type ExportedTheme, type ThemePackageUpload } from '../package.js';

const maxZipBytes = maxManifestBytes + maxThemeCssBytes + maxPackageTotalFontBytes + 65_536;

function entryName(path: string): string | undefined {
  // A zip may wrap its package in one directory, as a folder picker does.
  const name = path.replace(/^[^/]+\/(?=(?:manifest\.json|theme\.css|fonts\/))/, '');
  return name === 'manifest.json' || name === 'theme.css' || isThemeFontPath(name) ? name : undefined;
}

function fileLimit(name: string): number {
  if (name === 'manifest.json') return maxManifestBytes;
  return name === 'theme.css' ? maxThemeCssBytes : maxPackageFontBytes;
}

function readZip(bytes: Uint8Array): PackageResult<[string, Uint8Array][]> {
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
      const exceedsFontBudget = fontBytes > maxPackageTotalFontBytes;
      if (names.has(name) || names.size >= maxPackageFonts + 2 || originalSize > fileLimit(name) || exceedsFontBudget) {
        invalid = true;
        return false;
      }
      names.add(name);
      return true;
    } }),
    step: 'read design-system archive',
    fallback: undefined,
  });
  if (!files) return fail('Choose a readable design-system zip file.');
  if (invalid) return fail('The zip contains duplicate design-system files or exceeds the package limits.');
  return { ok: true, value: Object.entries(files) };
}

function fileArray(item: File, name: string): Promise<[string, Uint8Array]> {
  return item.arrayBuffer().then(bytes => [name, new Uint8Array(bytes)]);
}

async function readFolder(files: readonly File[]): Promise<PackageResult<[string, Uint8Array][]>> {
  const wanted = files.flatMap(item => {
    const name = entryName(item.webkitRelativePath || item.name);
    return name ? [{ item, name }] : [];
  });
  if (wanted.length > maxPackageFonts + 2) return fail('A design system can bring up to 8 font files.');
  if (wanted.some(({ item, name }) => item.size > fileLimit(name))) return fail('The folder exceeds the design-system file size limits.');
  // The aggregate budget also applies when picking files without an archive.
  const fontBytes = wanted.reduce((total, { item, name }) => total + (isThemeFontPath(name) ? item.size : 0), 0);
  if (fontBytes > maxPackageTotalFontBytes) return fail(totalFontSizeError);
  return { ok: true, value: await Promise.all(wanted.map(({ item, name }) => fileArray(item, name))) };
}

function parseManifest(bytes: Uint8Array): unknown {
  const text = decodeUtf8(bytes);
  if (text === undefined) return undefined;
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { return undefined; }
  return asRecord(parsed);
}

function packageFromEntries(entries: [string, Uint8Array][], options: ThemeCssOptions): PackageResult<ThemePackageUpload> {
  const names = entries.map(([path]) => entryName(path)!);
  if (new Set(names).size !== names.length) return fail('The package contains duplicate design-system files.');
  const files = Object.fromEntries(entries.map(([, data], index) => [names[index]!, data]));
  const raw = files['manifest.json'];
  if (!raw) return fail('A design system needs a manifest.json file.');
  if (raw.length > maxManifestBytes) return fail('manifest.json can be up to 16 KB.');
  const manifest = parseManifest(raw);
  if (!manifest) return fail('manifest.json must be valid UTF-8 JSON.');
  const checked = checkThemePackage({ manifest, css: files['theme.css'], files }, options);
  if (!checked.ok) return checked;
  const fonts = Object.fromEntries(checked.value.fonts.map(({ file, data }) => [file, toBase64(data)]));
  return { ok: true, value: { manifest, css: checked.value.css, fonts } };
}

export async function readThemeUpload(files: readonly File[], options: ThemeCssOptions = {}): Promise<PackageResult<ThemePackageUpload>> {
  const zip = files.length === 1 && /\.zip$/i.test(files[0]!.name) ? files[0] : undefined;
  if (zip && zip.size > maxZipBytes) return fail('The design-system zip is larger than the package allows.');
  const entries = zip ? readZip(new Uint8Array(await zip.arrayBuffer())) : await readFolder(files);
  return entries.ok ? packageFromEntries(entries.value, options) : entries;
}

export function downloadTheme({ manifest, css, fonts }: ExportedTheme): void {
  const encoder = new TextEncoder();
  const entries = { 'manifest.json': encoder.encode(JSON.stringify(manifest, null, 2)), 'theme.css': encoder.encode(css) };
  const files = manifest.fonts.map(({ file }) => [file, Uint8Array.from(atob(fonts[file]!), char => char.charCodeAt(0))]);
  const data = zipSync({ ...entries, ...Object.fromEntries(files) });
  const url = URL.createObjectURL(new Blob([new Uint8Array(data)]));
  const link = document.createElement('a');
  link.href = url;
  link.download = (manifest.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'design-system') + '.zip';
  link.click();
  // Let the browser start the download before dropping its object URL.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
