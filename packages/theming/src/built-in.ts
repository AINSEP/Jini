import type { BuiltInTheme } from './appearance.js';
import type { ThemeCssOptions } from './css.js';
import { isWoff2, type ThemeFont } from './manifest.js';
import { checkThemePackage } from './package.js';

type ThemeFolder = {
  manifest: unknown;
  css: string | Uint8Array;
  files?: Record<string, Uint8Array>;
};

/** Register a folder under a stable ID. Its label, layout and assets come from its manifest. */
export function defineBuiltInTheme(id: string, folder: ThemeFolder, policy: ThemeCssOptions = {}): BuiltInTheme {
  const checked = checkThemePackage({ ...folder, files: folder.files ?? {} }, policy);
  if (!checked.ok) throw new TypeError(checked.error);
  const { css, fonts, images, name, description, preview, backdrop, layout } = checked.value;
  return {
    id, css,
    manifest: {
      name, schemes: ['light', 'dark'],
      fonts: fonts.map(({ data: _data, ...font }) => font),
      ...(description ? { description } : {}),
      ...(preview ? { preview } : {}),
      ...(backdrop ? { backdrop } : {}),
      ...(layout ? { layout } : {}),
    },
    fonts: Object.fromEntries(fonts.map(({ file, data }) => [file, data])),
    images: Object.fromEntries(images.map(({ file, data }) => [file, data])),
  };
}

/** Older registrations may name font faces that the host loads separately. */
export function builtInFontFiles(theme: BuiltInTheme | undefined): (ThemeFont & { data: Uint8Array })[] {
  return theme?.manifest.fonts?.flatMap(font => {
    const data = theme.fonts?.[font.file];
    return data && isWoff2(data, data.byteLength) ? [{ ...font, data }] : [];
  }) ?? [];
}
