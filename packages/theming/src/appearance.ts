import type { PackageManifest, Preview, ThemeFont } from './manifest.js';

export const modes = ['light', 'dark', 'system'] as const;
export type ColorMode = typeof modes[number];
export type FontChoice = { id: string; label: string; family: string; importUrl?: string };
export type BuiltInTheme = { id: string; manifest: PackageManifest; css: string };
export type ImportedTheme = {
  id: string; name: string; base: string; css: string;
  description?: string; preview?: Preview; fonts?: ThemeFont[];
};

export type AppearanceSettings = { theme: string; mode: ColorMode; font: string; accent: string | null };
export type ThemeCard = { id: string; name: string; builtIn: boolean; description?: string; preview?: Preview };
export type AppearanceState = AppearanceSettings & { imported: ImportedTheme[]; themes: ThemeCard[] };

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
