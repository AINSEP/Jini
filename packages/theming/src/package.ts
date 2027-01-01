import { cssSizeError, fontSizeError, resolveThemePackageLimits, totalFontSizeError, type ThemePackageLimits } from './package-limits.js';
import { convert } from '@asamuzakjp/css-color';
import { accentInk, isAccent, type AppearanceSettings, type FontChoice, type TokenOverrides } from './appearance.js';
import { maxThemeCssBytes, normalizeSelector, splitThemeCss, stripCssComments, themeCssText, utf8Bytes, validateThemeCss, type ThemeCssOptions } from './css.js';
import { themeTokens } from './contract.js';
import { readThemeTokenLayer } from './token-overrides.js';
import { backdropSchemes, imageProblem, type ThemeBackdrop, type ThemeLayout } from './images.js';
import { fail, isWoff2, readManifest, swatchKeys,
  type PackageManifest, type PackageResult, type Preview, type Scheme, type Swatch, type ThemeFont } from './manifest.js';

type Blocks = { root: Map<string, string>; light: Map<string, string>; dark: Map<string, string> };
const blockNames = {
  ':root': 'root', ':root[data-color-scheme="light"]': 'light', ':root[data-color-scheme="dark"]': 'dark',
} as const;
const swatchTokens = { bg: '--bg', surface: '--surface', text: '--fg', accent: '--highlight', border: '--border' };

export type CheckedPackage = { name: string; description: string; preview?: Preview; css: string; fonts: (ThemeFont & { data: Uint8Array })[];
  backdrop?: ThemeBackdrop; layout?: ThemeLayout; images: { file: string; data: Uint8Array }[] };
export type ThemePackage = { manifest: PackageManifest; css: string };
/** `fonts` and `images` map the paths named in manifest.json to base64. */
export type ThemePackageUpload = { manifest: unknown; css: string; fonts?: Record<string, string>; images?: Record<string, string> };
export type ExportedTheme = ThemePackage & { fonts: Record<string, string>; images?: Record<string, string> };
export type LookOptions = ThemeCssOptions & { fontChoices?: readonly FontChoice[] };
type Look = Pick<AppearanceSettings, 'font' | 'accent' | 'schemeAccents'> & { theme?: string; tokenOverrides?: TokenOverrides };

function savedLayer(look: Look, options: ThemeCssOptions) {
  const { theme, tokenOverrides } = look;
  if (theme === undefined || !tokenOverrides || !Object.hasOwn(tokenOverrides, theme)) return undefined;
  // Direct callers of composeThemeCss can supply appearance state outside the service.
  return readThemeTokenLayer(tokenOverrides[theme], options);
}

/** The token blocks of a theme.css that passed validateThemeCss. */
export function readThemeTokens(css: string, options: ThemeCssOptions = {}): Blocks {
  const blocks: Blocks = { root: new Map(), light: new Map(), dark: new Map() };
  const rules = stripCssComments(splitThemeCss(css, options).rules);
  for (const [, selector, body] of rules.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const key = normalizeSelector(selector!) as keyof typeof blockNames;
    const block = blockNames[key];
    if (!block) continue;
    readDeclarations(body!, blocks[block]);
  }
  return blocks;
}

function readDeclarations(body: string, block: Map<string, string>): void {
  for (const declaration of body.split(';')) {
    const colon = declaration.indexOf(':');
    if (colon > 0) block.set(declaration.slice(0, colon).trim(), declaration.slice(colon + 1).trim());
  }
}

/** Scheme selectors outrank root selectors within a sheet; a later sheet overrides the resolved base. */
export function effectiveTokens(sheets: readonly string[], scheme: Scheme, options: ThemeCssOptions = {}): Map<string, string> {
  return mergeBlocks(sheets.map(sheet => readThemeTokens(sheet, options)), scheme);
}

function mergeBlocks(sheets: readonly Blocks[], block: keyof Blocks): Map<string, string> {
  return new Map(sheets.flatMap(sheet => block === 'root' ? [...sheet.root] : [...sheet.root, ...sheet[block]]));
}

/** Expand var() references up to eight substitutions. Cycles remain unresolved. */
export function resolveToken(tokens: ReadonlyMap<string, string>, name: string, maxBytes = maxThemeCssBytes): string {
  let value = tokens.get(name) ?? '';
  for (let depth = 0; depth < 8 && value.includes('var('); depth++) {
    const next = expandToken(value, tokens, maxBytes);
    if (next === undefined || next === value) break;
    value = next;
  }
  return value;
}

function expandToken(value: string, tokens: ReadonlyMap<string, string>, maxBytes: number): string | undefined {
  let output = '';
  let start = 0;
  for (const match of value.matchAll(/var\(\s*(--[\w-]+)\s*(?:,\s*([^()]*))?\)/g)) {
    output += value.slice(start, match.index) + (tokens.get(match[1]!) ?? match[2]?.trim() ?? '');
    start = match.index + match[0].length;
    // The depth bound alone cannot curb repeated references that multiply the output.
    if (output.length > maxBytes) return undefined;
  }
  output += value.slice(start);
  return output.length > maxBytes ? undefined : output;
}

/** Card colours use the theme's own CSS values, independent of a browser document. */
export function previewFromCss(sheets: readonly string[], options: ThemeCssOptions = {}): Preview {
  const { maxThemeCssBytes } = resolveThemePackageLimits(options.packageLimits);
  const swatch = (scheme: Scheme): Swatch => {
    const tokens = effectiveTokens(sheets, scheme, options);
    return Object.fromEntries(swatchKeys.map(key => [key, resolveToken(tokens, swatchTokens[key], maxThemeCssBytes)])) as Swatch;
  };
  return { light: swatch('light'), dark: swatch('dark') };
}

function hexSwatch(swatch: Swatch): Swatch | undefined {
  const entries = swatchKeys.map(key => [key, convert.colorToHex(swatch[key])] as const);
  return entries.every(([, value]) => value !== null) ? Object.fromEntries(entries) as Swatch : undefined;
}

function exportPreview(preview: Preview): Preview | undefined {
  // Computed CSS colours are not necessarily representable without browser context. The
  // manifest preview is optional, so omit an unresolved swatch instead of inventing a colour.
  const light = hexSwatch(preview.light);
  const dark = hexSwatch(preview.dark);
  return light && dark ? { light, dark } : undefined;
}

function fontOverride(font: FontChoice | undefined, options: ThemeCssOptions): { family: string; imports: string[] } | undefined {
  if (!font || !/^[A-Za-z0-9][A-Za-z0-9 _-]{0,59}$/.test(font.family)) return undefined;
  const rule = font.importUrl ? `@import url('${font.importUrl}');` : '';
  return { family: `'${font.family}', -apple-system, BlinkMacSystemFont, system-ui, sans-serif`,
    imports: splitThemeCss(rule, options).imports };
}

function lookOverrides(look: Look, options: LookOptions): { imports: string[]; overrides: Map<string, string> } {
  const overrides = new Map<string, string>();
  const font = fontOverride(options.fontChoices?.find(item => item.id === look.font), options);
  if (font) {
    overrides.set('--font-ui', font.family);
    overrides.set('--font-display', font.family);
  }
  return { imports: font?.imports ?? [], overrides };
}

function accentOverrides({ accent, schemeAccents }: Look, block: 'root' | 'light' | 'dark') {
  const overrides = new Map<string, string>();
  const color = schemeAccents?.[block === 'root' ? 'light' : block] ?? accent;
  if (isAccent(color)) {
    overrides.set('--highlight', color);
    overrides.set('--highlight-ink', accentInk(color));
    // The pill navigation draws its current icon on the accent, so it needs the same readable ink.
    overrides.set('--nav-pill-ink', accentInk(color));
  }
  return overrides;
}

/** Both mode blocks repeat root tokens so a receiving host's mode blocks cannot change the look. */
export function composeThemeCss(sheets: readonly string[], look: Look, options: LookOptions = {}): string {
  const { imports, rules } = composeThemeLayer(sheets, look, options);
  return [...imports, ...rules].join('\n\n') + '\n';
}

export function composeThemeLayer(sheets: readonly string[], look: Look, options: LookOptions) {
  const { imports, overrides } = lookOverrides(look, options);
  const allImports = new Set([...sheets.flatMap(sheet => splitThemeCss(sheet, options).imports), ...imports]);
  const blocks = sheets.map(sheet => readThemeTokens(sheet, options));
  const saved = savedLayer(look, options);
  const rules = Object.entries(blockNames).map(([selector, block]) => {
    // Only explicit scheme selectors should apply a mode-specific tweak.
    const tokens = block === 'root' ? {} : saved?.[block];
    const effective = new Map([...mergeBlocks(blocks, block), ...overrides, ...accentOverrides(look, block), ...Object.entries(tokens ?? {})]);
    return selector + ' {\n' + Array.from(effective, ([name, value]) => '  ' + name + ': ' + value + ';').join('\n') + '\n}';
  });
  return { imports: [...allImports], rules };
}

/** manifest.json and theme.css for the active look, in the same format that import accepts. */
export function exportPackage({ name, description, sheets, look, fonts = [], backdrop, layout }: {
  name: string; description?: string; sheets: readonly string[]; look: Look; fonts?: ThemeFont[];
  backdrop?: ThemeBackdrop | undefined; layout?: ThemeLayout | undefined;
}, options: LookOptions = {}): ThemePackage {
  const css = composeThemeCss(sheets, look, options);
  const { maxThemeCssBytes } = resolveThemePackageLimits(options.packageLimits);
  if (utf8Bytes(css) > maxThemeCssBytes) {
    throw Object.assign(new RangeError(cssSizeError(maxThemeCssBytes)), { code: 'export-too-large' });
  }
  const preview = exportPreview(previewFromCss([css], options));
  const manifest: PackageManifest = { name, ...(description ? { description } : {}), schemes: ['light', 'dark'], fonts,
    ...(preview ? { preview } : {}), ...(backdrop ? { backdrop } : {}), ...(layout ? { layout } : {}) };
  return { manifest, css };
}

function checkedFonts(listed: ThemeFont[], files: Record<string, Uint8Array>, limits: ThemePackageLimits): PackageResult<CheckedPackage['fonts']> {
  const fonts: CheckedPackage['fonts'] = [];
  let totalBytes = 0;
  for (const font of listed) {
    const data = files[font.file];
    if (!(data instanceof Uint8Array)) return fail('A font listed in manifest.json is missing from the package.');
    if (data.byteLength > limits.maxPackageFontBytes) return fail(fontSizeError(limits.maxPackageFontBytes));
    totalBytes += data.byteLength;
    // Direct callers can import decoded fonts without using the browser or base64 adapters.
    if (totalBytes > limits.maxPackageTotalFontBytes) return fail(totalFontSizeError(limits.maxPackageTotalFontBytes));
    if (!isWoff2(data, limits.maxPackageFontBytes)) return fail('A font is not a valid WOFF2 file.');
    fonts.push({ ...font, data });
  }
  return { ok: true, value: fonts };
}

function checkedImages(backdrop: ThemeBackdrop | undefined, files: Record<string, Uint8Array>,
  { maxPackageImageBytes }: ThemePackageLimits): PackageResult<CheckedPackage['images']> {
  const images: CheckedPackage['images'] = [];
  // Both modes may share one picture.
  for (const file of new Set(backdrop ? backdropSchemes.map(scheme => backdrop[scheme]) : [])) {
    const data = files[file];
    if (!(data instanceof Uint8Array)) return fail('A backdrop picture listed in manifest.json is missing from the package.');
    const problem = imageProblem(file, data, maxPackageImageBytes);
    if (problem) return fail(problem);
    images.push({ file, data });
  }
  return { ok: true, value: images };
}

function checkedCss(input: unknown, options: ThemeCssOptions): PackageResult<string> {
  if (typeof input !== 'string' && !(input instanceof Uint8Array)) return fail('A theme needs a theme.css file.');
  const checked = validateThemeCss(input, options);
  if (!checked.ok) return fail('theme.css: ' + checked.error);
  const css = themeCssText(input)!;
  const blocks = readThemeTokens(css, options);
  if (!blocks.dark.size) return fail('theme.css needs a :root[data-color-scheme="dark"] block, so the theme also works in dark mode.');
  const required = (options.tokenContract ?? themeTokens).filter(token => token.required).map(token => token.name);
  const missing = required.filter(name => !blocks.root.has(name) && !(blocks.light.has(name) && blocks.dark.has(name)));
  if (missing.length) return fail('Set each required token in :root or in both scheme blocks. Missing: ' + missing.join(', ') + '.');
  return { ok: true, value: css };
}

/** Validate manifest, token-only CSS, and each listed WOFF2 file and backdrop picture. */
export function checkThemePackage({ manifest, css, files }: { manifest: unknown; css: unknown; files: Record<string, Uint8Array> },
  options: ThemeCssOptions = {}): PackageResult<CheckedPackage> {
  const limits = resolveThemePackageLimits(options.packageLimits);
  const raw = readManifest(manifest, limits);
  if (!raw.ok) return raw;
  const fonts = checkedFonts(raw.value.fonts, files, limits);
  if (!fonts.ok) return fonts;
  const images = checkedImages(raw.value.backdrop, files, limits);
  if (!images.ok) return images;
  const sheet = checkedCss(css, options);
  if (!sheet.ok) return sheet;
  const { name, description = '', preview, backdrop, layout } = raw.value;
  return { ok: true, value: { name, description, ...(preview ? { preview } : {}), css: sheet.value, fonts: fonts.value,
    images: images.value, ...(backdrop ? { backdrop } : {}), ...(layout ? { layout } : {}) } };
}

/** Chunking avoids hitting the argument limit for an otherwise valid font file. */
export function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(binary);
}
