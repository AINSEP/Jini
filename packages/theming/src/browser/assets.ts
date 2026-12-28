import type { BuiltInTheme, ImportedTheme } from '../appearance.js';
import { builtInFontFiles } from '../built-in.js';
import { imageMimeType, readBackdrop, type ThemeBackdrop } from '../images.js';
import { isThemeFont, type ThemeFont } from '../manifest.js';
import { resolveThemePackageLimits } from '../package-limits.js';
import { toBase64, type LookOptions } from '../package.js';

/** The payload of the existing appearance service's fonts operation. */
export type BrowserThemeFont = Omit<ThemeFont, 'file'> & { data: string };

export type BrowserAssetPort = {
  fonts?(input: { id: string }): Promise<{ fonts: readonly BrowserThemeFont[] }>;
  backdrop?(input: { id: string }): Promise<{ backdrop?: ThemeBackdrop }>;
};

const base64 = /^[A-Za-z0-9+/]+={0,2}$/;

function usableFont(font: BrowserThemeFont, maxBytes: number): boolean {
  return isThemeFont({ ...font, file: 'fonts/face.woff2' }) && typeof font.data === 'string'
    && font.data.length <= Math.ceil(maxBytes / 3) * 4 && base64.test(font.data);
}

export function fontFaceCss(fonts: readonly BrowserThemeFont[], options: LookOptions): string {
  const limits = resolveThemePackageLimits(options.packageLimits);
  return fonts.slice(0, limits.maxPackageFonts).filter(font => usableFont(font, limits.maxPackageFontBytes))
    .map(({ family, style, weight, data }) => `@font-face { font-family: '${family}'; src: url('data:font/woff2;base64,${data}') format('woff2'); font-weight: ${weight}; font-style: ${style}; font-display: swap; }`)
    .join('\n');
}

function bundledBackdrop({ manifest, images }: BuiltInTheme): ThemeBackdrop | undefined {
  const backdrop = readBackdrop(manifest.backdrop);
  if (!backdrop || !images) return undefined;
  const { light, dark } = backdrop;
  const url = (path: string) => `data:${imageMimeType(path)};base64,${toBase64(images[path]!)}`;
  return images[light] && images[dark] ? { light: url(light), dark: url(dark) } : undefined;
}

export function bundledAssets(base: BuiltInTheme, options: LookOptions) {
  const fonts = builtInFontFiles(base).map(({ data, ...font }) => ({ ...font, data: toBase64(data) }));
  return { fontCss: fontFaceCss(fonts, options), backdrop: bundledBackdrop(base) };
}

export function safeBackdrop(backdrop: ThemeBackdrop | undefined, options: LookOptions): ThemeBackdrop | undefined {
  const { maxPackageImageBytes } = resolveThemePackageLimits(options.packageLimits);
  const usable = (url: unknown): boolean => typeof url === 'string' && url.length <= Math.ceil(maxPackageImageBytes / 3) * 4 + 32
    && /^data:image\/(?:jpeg|png|webp);base64,[a-zA-Z0-9+/]+={0,2}$/.test(url);
  return usable(backdrop?.light) && usable(backdrop?.dark) ? backdrop : undefined;
}

export function assetSource(custom: ImportedTheme | undefined) {
  // The cached copy of a theme spells "no fonts" as an empty list, the server's leaves it out.
  return custom ? JSON.stringify([custom.id, custom.backdrop, custom.fonts ?? []]) : '';
}
