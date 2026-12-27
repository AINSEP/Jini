import type { ThemeTokenOverrides, TokenOverrides } from './appearance.js';
import { utf8Bytes, validThemeToken, type ThemeCssOptions } from './css.js';
import { asRecord } from './manifest.js';
import { resolveThemePackageLimits } from './package-limits.js';

const schemes = ['light', 'dark'] as const;

function readMode(input: unknown): Record<string, string> {
  return Object.fromEntries(Object.entries(asRecord(input) ?? {}).flatMap(([name, value]) =>
    typeof value === 'string' && validThemeToken(name, value) ? [[name, value]] : []));
}

export function fitsTokenOverrides(layer: ThemeTokenOverrides, options: ThemeCssOptions): boolean {
  // Count the whole layer so repeated partial saves cannot grow it beyond a theme's CSS budget.
  return utf8Bytes(JSON.stringify(layer)) <= resolveThemePackageLimits(options.packageLimits).maxThemeCssBytes;
}

export function readTokenOverrides(input: unknown, exists: (id: string) => boolean, options: ThemeCssOptions): TokenOverrides {
  return Object.fromEntries(Object.entries(asRecord(input) ?? {}).flatMap(([id, value]) => {
    // Files may predate token overrides or may have been edited outside the service.
    if (!exists(id)) return [];
    const layer = asRecord(value);
    const clean = Object.fromEntries(schemes.map(mode => [mode, readMode(layer?.[mode])]));
    return hasTokens(clean) && fitsTokenOverrides(clean, options) ? [[id, clean]] : [];
  }));
}

export function hasTokens(layer: ThemeTokenOverrides): boolean {
  return Object.values(layer).some(tokens => Object.keys(tokens).length);
}
