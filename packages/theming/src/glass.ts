/**
 * Glass: smoky frosted panels, lamplight by night and daylight by day. Opt-in: a host adds it to
 * its built-in themes and loads `@jini-ai/theming/shell.css`.
 *
 * It ships without pictures. A host gives its own to `createGlassTheme`; without them the panels
 * float over a soft gradient made from the --canvas-* tokens. The default panel strengths were chosen
 * so text stays readable over pure black and pure white, so a host's choice cannot break contrast.
 *
 * --bg stays solid because pages also use it as ink, and because it is what shows when the reader
 * asks for less transparency.
 * The fonts are only named; a host that wants them loads them itself.
 */
import type { BuiltInTheme } from './appearance.js';
import { createGlassBaseTheme } from './glass-base.js';
import { backdropSchemes, imageProblem, type ThemeBackdrop } from './images.js';
import { resolveThemePackageLimits, type ThemePackageLimits } from './package-limits.js';

export type GlassPicture = { type: 'webp' | 'png' | 'jpeg'; bytes: Uint8Array };
/** One picture per colour mode, so neither mode is left without one. */
export type GlassPictures = { light: GlassPicture; dark: GlassPicture };
export type GlassThemeOptions = {
  pictures?: GlassPictures;
  /**
   * `clear` lets more of the picture through dark panels and softens the light status colours. It suits
   * pictures chosen for it: over a very bright or very dark one, some text falls below 4.5:1.
   * The default, `readable`, holds that ratio over any picture.
   */
  panels?: 'readable' | 'clear';
  /** Pass the limits given to `createAppearance`, if you changed any. */
  packageLimits?: Partial<ThemePackageLimits>;
};

// The slot for a pair that ships with the theme: filling it needs no API change.
const shippedPictures: GlassPictures | undefined = undefined;

const clearPanelsCss = `:root { --ok: #0f4720; --danger: #7f1008; }
:root[data-color-scheme="dark"] {
  --surface-2: rgb(255 255 255 / .05); --shell-opacity: 65%; --card-sheen: rgb(255 255 255 / .1); --nav-active-bg: rgb(255 255 255 / .18);
  --faint: #ebe4de; --ok: #d3f5ce; --danger: #ffdfd9;
}
`;

function pictureFiles(pictures: GlassPictures, maxBytes: number) {
  const backdrop: ThemeBackdrop = { light: '', dark: '' };
  const images: Record<string, Uint8Array> = {};
  for (const scheme of backdropSchemes) {
    const { type, bytes } = pictures[scheme];
    const path = `images/${scheme}.${type}`;
    const problem = imageProblem(path, bytes, maxBytes);
    if (problem) {
      throw Object.assign(new TypeError(`Glass ${scheme} picture: ${problem}`), { code: 'THEME_PICTURE_INVALID' });
    }
    backdrop[scheme] = path;
    images[path] = bytes;
  }
  return { backdrop, images };
}

/**
 * Glass with the host's own pictures. They pass the same size and file checks as the pictures in an
 * imported theme package, and `service.backdrop({ id })` hands them to the page.
 */
export function createGlassTheme({ pictures = shippedPictures, panels, packageLimits }: GlassThemeOptions = {}): BuiltInTheme {
  const base = createGlassBaseTheme();
  const theme = panels === 'clear' ? { ...base, css: base.css + clearPanelsCss } : base;
  if (!pictures) return theme;
  const { backdrop, images } = pictureFiles(pictures, resolveThemePackageLimits(packageLimits).maxPackageImageBytes);
  return { ...theme, manifest: { ...theme.manifest, backdrop }, images };
}

/** Glass with no pictures of the host's own. */
export const glassTheme: BuiltInTheme = createGlassTheme();
