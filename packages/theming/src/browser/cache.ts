import { accentFields, parseAccent } from '../accent.js';
import { orFallbackSync } from '@jini-ai/core/errors/idioms';
import { defaultAppearance, isMode, type AppearanceState, type ImportedTheme } from '../appearance.js';
import { validateThemeCss } from '../css.js';
import { readBackdrop, readLayout } from '../images.js';
import { asRecord, isThemeFont } from '../manifest.js';
import { readTokenOverrides } from '../token-overrides.js';
import type { BrowserThemeOptions } from './render.js';

function cachedImport(input: unknown, options: BrowserThemeOptions): ImportedTheme | undefined {
  const raw = asRecord(input);
  if (!raw) return undefined;
  const { id, base, name, css } = raw;
  if (typeof id !== 'string' || typeof base !== 'string' || typeof name !== 'string' || typeof css !== 'string') return undefined;
  // The cache can outlive a deployed theme or the policy that accepted an import.
  if (!options.themes.some(theme => theme.id === base) || !validateThemeCss(css, options).ok) return undefined;
  return { id, name, base, css, ...cachedAssets(raw) };
}

function cachedAssets(raw: Record<string, unknown>): Pick<ImportedTheme, 'layout' | 'backdrop' | 'fonts'> {
  const layout = readLayout(raw.layout);
  const backdrop = readBackdrop(raw.backdrop);
  const fonts = Array.isArray(raw.fonts) ? raw.fonts.filter(isThemeFont) : [];
  return { fonts, ...(layout ? { layout } : {}), ...(backdrop ? { backdrop } : {}) };
}

export function initialAppearance(options: BrowserThemeOptions): AppearanceState {
  return {
    ...defaultAppearance, theme: options.themes[0].id, imported: [],
    themes: options.themes.map(({ id, manifest }) => ({ ...manifest, id, builtIn: true })),
  };
}

function restore(raw: Record<string, unknown>, fallback: AppearanceState, options: BrowserThemeOptions): AppearanceState {
  const custom = cachedImport(raw.custom, options);
  const themes = custom ? [...fallback.themes, { id: custom.id, name: custom.name, builtIn: false }] : fallback.themes;
  const theme = themes.find(card => card.id === raw.theme)?.id ?? fallback.theme;
  return {
    themes, theme, imported: custom ? [custom] : [],
    mode: isMode(raw.mode) ? raw.mode : fallback.mode,
    font: typeof raw.font === 'string' ? raw.font : fallback.font,
    ...accentFields(parseAccent(raw.schemeAccents ?? raw.accent)),
    tokenOverrides: readTokenOverrides(raw.tokenOverrides, id => id === theme, options),
  };
}

export function readAppearanceCache(
  browser: Window, key: string, options: BrowserThemeOptions, report: (error: unknown) => void,
): AppearanceState {
  const fallback = initialAppearance(options);
  // Privacy settings, malformed data and restricted frames can make a local cache unavailable.
  return orFallbackSync({
    step: 'read appearance cache', fallback,
    work: () => {
      const raw = asRecord(JSON.parse(browser.localStorage.getItem(key) ?? 'null'));
      return raw?.version === 1 ? restore(raw, fallback, options) : fallback;
    },
  }, { observe: ({ error }) => report(error) });
}

export function writeAppearanceCache(browser: Window, key: string, state: AppearanceState, report: (error: unknown) => void): void {
  const { theme, mode, font, schemeAccents, accent } = state;
  const custom = state.imported.find(item => item.id === theme);
  const tokenOverrides = Object.fromEntries(Object.entries(state.tokenOverrides ?? {}).filter(([id]) => id === theme));
  // The painted look and server settings remain usable if storage is disabled or full.
  orFallbackSync({
    step: 'write appearance cache', fallback: undefined,
    work: () => browser.localStorage.setItem(key, JSON.stringify({ version: 1, theme, mode, font, schemeAccents, accent, custom, tokenOverrides })),
  }, { observe: ({ error }) => report(error) });
}
