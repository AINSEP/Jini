import { ToolInputError } from '@jini-ai/core';
import { isAccent, isMode, maxImportedThemes, type AppearanceRefusalCode, type AppearanceSettings, type AppearanceState, type BuiltInTheme, type FontChoice, type ImportedTheme, type ThemeCard } from '../appearance.js';
import { decodeUtf8, validateThemeCss, type ThemeCssOptions } from '../css.js';
import { asRecord, isThemeFont, readPreview, maxPackageFonts, type ThemeFont } from '../manifest.js';
import { previewFromCss } from '../package.js';

export type AppearanceStore = {
  read(key: string): Promise<Uint8Array | undefined>;
  /** Atomically replace the value, so a reader sees the old bytes or the new bytes, never a partial write. */
  write(key: string, bytes: Uint8Array): Promise<void>;
  /** Removing a key that does not exist is a no-op. */
  remove(key: string): Promise<void>;
};

export type StoreContext = {
  store: AppearanceStore; themes: readonly BuiltInTheme[]; defaults: AppearanceSettings;
  options: ThemeCssOptions & { fontChoices?: readonly FontChoice[] };
};

export type Stored = AppearanceSettings & { imported: ImportedTheme[] };
export const settingsKey = 'appearance.json';
export const fontKey = (id: string, file: string): string => `appearance-fonts/${id}/${file.slice('fonts/'.length)}`;
const customId = /^custom-[a-z0-9-]{1,40}$/;

export function refuse(message: string, code: AppearanceRefusalCode = 'package-invalid'): never {
  throw Object.assign(new ToolInputError({ message }), { code });
}

export function parseRecord(text: string | undefined): Record<string, unknown> | undefined {
  if (text === undefined) return undefined;
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { return undefined; }
  return asRecord(parsed);
}

export function fontAllowed(font: unknown, options: StoreContext['options']): font is string {
  return font === 'theme' || !!options.fontChoices?.some(item => item.id === font);
}

export function themeExists(id: unknown, imported: ImportedTheme[], { themes, defaults }: StoreContext): id is string {
  return id === defaults.theme || themes.some(theme => theme.id === id) || imported.some(theme => theme.id === id);
}

function storedFonts(input: unknown): ThemeFont[] {
  if (!Array.isArray(input)) return [];
  return input.filter(isThemeFont).filter(font => /^fonts\/\d{1,2}\.woff2$/.test(font.file)).slice(0, maxPackageFonts);
}

function storedTheme(input: unknown, context: StoreContext): ImportedTheme | undefined {
  const raw = asRecord(input);
  if (!raw) return undefined;
  const { id, name, base, css } = raw;
  if (typeof id !== 'string' || !customId.test(id) || typeof name !== 'string') return undefined;
  if (!themeExists(base, [], context) || typeof css !== 'string' || !validateThemeCss(css, context.options).ok) return undefined;
  return { id, name: name.slice(0, 60), base, css, ...themeMetadata(raw) };
}

function themeMetadata({ description, preview: input, fonts: list }: Record<string, unknown>): Partial<ImportedTheme> {
  const preview = readPreview(input);
  const fonts = storedFonts(list);
  return { ...(typeof description === 'string' ? { description: description.slice(0, 200) } : {}),
    ...(preview ? { preview } : {}), ...(fonts.length ? { fonts } : {}) };
}

function readImported(input: unknown, context: StoreContext): ImportedTheme[] {
  if (!Array.isArray(input)) return [];
  return input.slice(0, maxImportedThemes).flatMap(value => {
    const parsed = storedTheme(value, context);
    return parsed ? [parsed] : [];
  });
}

export async function readSettings(context: StoreContext): Promise<Stored> {
  const { store, defaults, options } = context;
  const bytes = await store.read(settingsKey);
  const raw = (bytes && parseRecord(decodeUtf8(bytes))) || {};
  // Revalidate stored CSS because it can be hand-edited outside the service.
  const imported = readImported(raw.imported, context);
  return {
    theme: themeExists(raw.theme, imported, context) ? raw.theme : defaults.theme,
    mode: isMode(raw.mode) ? raw.mode : defaults.mode,
    font: fontAllowed(raw.font, options) ? raw.font : defaults.font,
    accent: isAccent(raw.accent) ? raw.accent.toLowerCase() : null,
    imported,
  };
}

function card(id: string, name: string, builtIn: boolean, { description, preview }: { description?: string; preview?: ThemeCard['preview'] }): ThemeCard {
  return { id, name, builtIn, ...(description ? { description } : {}), ...(preview ? { preview } : {}) };
}

export function appearanceState(settings: Stored, { themes, options }: StoreContext): AppearanceState {
  const builtIn = themes.map(({ id, manifest }) => card(id, manifest.name, true, manifest));
  const custom = settings.imported.map(theme => {
    const base = themes.find(item => item.id === theme.base);
    const sheets = base ? [base.css, theme.css] : [theme.css];
    const preview = theme.preview ?? previewFromCss(sheets, options);
    return card(theme.id, theme.name, false, { ...theme, preview });
  });
  return { ...settings, themes: [...builtIn, ...custom] };
}
