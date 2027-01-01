import type { ThemeBackdrop, ThemeLayout } from './images.js';
import type { PackageManifest, Preview, Scheme, ThemeFont } from './manifest.js';

export const modes = ['light', 'dark', 'system'] as const;
export type ColorMode = typeof modes[number];
export type FontChoice = { id: string; label: string; family: string; importUrl?: string };
export type BuiltInTheme = {
  id: string; manifest: PackageManifest; css: string;
  /** Bytes of the pictures manifest.backdrop names, keyed `images/…`, so that an export can carry them. */
  images?: Readonly<Record<string, Uint8Array>>;
  /** Bytes of the WOFF2 files manifest.fonts names, keyed by package path. */
  fonts?: Readonly<Record<string, Uint8Array>>;
};
export type ImportedTheme = {
  /** Pasted CSS on top of a built-in theme. */
  layer?: true;
  id: string; name: string; base: string; css: string;
  description?: string; preview?: Preview; fonts?: ThemeFont[];
  backdrop?: ThemeBackdrop; layout?: ThemeLayout;
};

export type AppearanceSettings = { theme: string; mode: ColorMode; font: string; accent: string | null; schemeAccents?: { light: string; dark: string } | null };
export type ThemeTokenOverrides = Partial<Record<Scheme, Record<string, string>>>;
export type TokenOverrides = Record<string, ThemeTokenOverrides>;
export type TokenOverridePatch =
  | {
      /** Set with tokens for a token-only patch. Its mode selects a layer. */
      themeId: string;
      mode: Scheme;
      tokens: Record<string, string | null>;
      reset?: never;
    }
  | { themeId: string; mode: Scheme; reset: true; tokens?: never }
  | { themeId: string; tokens: null; mode?: never; reset?: never };
export type AppearancePatch = TokenOverridePatch | (Partial<AppearanceSettings> & {
  rememberThemeOverrides?: boolean;
  resetThemeOverrides?: boolean;
  themeId?: never;
  tokens?: never;
  reset?: never;
});
export type ThemeCard = { id: string; name: string; builtIn: boolean; description?: string; preview?: Preview; layout?: ThemeLayout };
export type AppearanceState = AppearanceSettings & {
  imported: ImportedTheme[];
  themes: ThemeCard[];
  rememberThemeOverrides?: boolean;
  tokenOverrides?: TokenOverrides;
  /** Present when a read had to use defaults because the saved settings were unreadable. */
  settingsError?: string;
};

export const appearanceRefusalText = {
  'theme-not-found': 'That theme is no longer available. Choose another one.',
  'mode-invalid': 'Choose light, dark, or system color mode.',
  'font-not-available': 'That font is no longer available. Choose another font.',
  'accent-invalid': 'Choose a six-digit hex accent colour.',
  'package-invalid': 'Check manifest.json, theme.css, and the listed fonts before importing.',
  'css-invalid': 'Check that theme.css uses supported tokens and approved font imports.',
  'font-invalid': 'Replace the unreadable font with a valid WOFF2 file.',
  'font-too-large': 'Reduce the size of the font files to fit the theme package limits.',
  'stored-font-invalid': 'A saved font is damaged or missing. Reimport the theme with a valid font.',
  'image-invalid': 'Replace the unreadable backdrop picture with a valid image file.',
  'image-too-large': 'Reduce the size of the backdrop pictures to fit the package limits.',
  'stored-image-invalid': 'A saved backdrop picture is damaged or missing. Reimport the theme with a valid picture.',
  'theme-limit': 'Remove an imported theme before adding another.',
  'theme-name-taken': 'Choose a different name for this theme.',
  'export-too-large': 'Reduce the size of the active theme CSS before exporting.',
} as const;

export type AppearanceRefusalCode = keyof typeof appearanceRefusalText;

export const maxImportedThemes = 20;
export const defaultTheme = 'glide';
export const defaultAppearance: AppearanceSettings = { theme: defaultTheme, mode: 'system', font: 'theme', accent: null };
export const isMode = (value: unknown): value is ColorMode => modes.includes(value as ColorMode);
export const isAccent = (value: unknown): value is string => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);

/** Black or white, whichever reads better on the accent (WCAG relative luminance). */
export function accentInk(hex: string): '#000000' | '#ffffff' {
  const channel = (offset: number) => {
    const value = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
  return (luminance + 0.05) / 0.05 >= 1.05 / (luminance + 0.05) ? '#000000' : '#ffffff';
}
