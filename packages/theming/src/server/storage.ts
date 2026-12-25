import { ToolInputError } from '@jini-ai/core';
import { isAccent, isMode, type AppearanceRefusalCode, type AppearanceSettings, type AppearanceState, type BuiltInTheme, type FontChoice, type ImportedTheme, type ThemeCard } from '../appearance.js';
import { decodeUtf8, validateThemeCss, type ThemeCssOptions } from '../css.js';
import { readBackdrop, readLayout, type ThemeLayout } from '../images.js';
import { asRecord, isThemeFont, readPreview, type ThemeFont } from '../manifest.js';
import { previewFromCss } from '../package.js';

export type AppearanceStore = {
  read(key: string): Promise<Uint8Array | undefined>;
  /** Atomically replace the value, so a reader sees the old bytes or the new bytes, never a partial write. */
  write(key: string, bytes: Uint8Array): Promise<void>;
  /** Removing a key that does not exist is a no-op. */
  remove(key: string): Promise<void>;
};

/** A failed read must not release the store lock while sibling reads are still in flight. */
export async function awaitThemeReads<T>(reads: Promise<T>[]): Promise<T[]> {
  try {
    return await Promise.all(reads);
  } catch (error) {
    await Promise.allSettled(reads);
    throw error;
  }
}

export type StoreContext = {
  store: AppearanceStore; themes: readonly BuiltInTheme[]; defaults: AppearanceSettings;
  options: ThemeCssOptions & {
    fontChoices?: readonly FontChoice[]; maxImportedThemes?: number; uniqueThemeNames?: boolean; keepModeUnset?: boolean;
  };
};

/** `modeUnset` marks that no color mode has been stored yet; it is never persisted or returned. */
export type Stored = AppearanceSettings & { imported: ImportedTheme[]; modeUnset?: true };
export const settingsKey = 'appearance.json';
export const fontKey = (id: string, file: string): string => `appearance-fonts/${id}/${file.slice('fonts/'.length)}`;
export const imageKey = (id: string, file: string): string => `appearance-images/${id}/${file.slice('images/'.length)}`;

/** Every stored file an imported theme owns. */
export function themeFileKeys({ id, fonts = [], backdrop }: ImportedTheme): string[] {
  const images = new Set(backdrop ? [backdrop.light, backdrop.dark] : []);
  return [...fonts.map(font => fontKey(id, font.file)), ...[...images].map(file => imageKey(id, file))];
}
const customId = /^custom-[\w-]{1,40}$/;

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

/** Some settings files name a stored font `0.woff2`; the bytes live under the same key as `fonts/0.woff2`. */
function withFontFolder(font: unknown): unknown {
  const raw = asRecord(font);
  return raw && typeof raw.file === 'string' && /^\d+\.woff2$/.test(raw.file) ? { ...raw, file: `fonts/${raw.file}` } : font;
}

function storedFonts(input: unknown): ThemeFont[] {
  if (!Array.isArray(input)) return [];
  return input.map(withFontFolder).filter(isThemeFont).filter(font => /^fonts\/\d+\.woff2$/.test(font.file));
}

function storedTheme(input: unknown, context: StoreContext): ImportedTheme | undefined {
  const raw = asRecord(input);
  if (!raw) return undefined;
  const { id, name, base, css } = raw;
  if (typeof id !== 'string' || !customId.test(id) || typeof name !== 'string') return undefined;
  if (!themeExists(base, [], context) || typeof css !== 'string' || !validateThemeCss(css, context.options).ok) return undefined;
  return { id, name, base, css, ...themeMetadata(raw), ...themeFrame(raw) };
}

function themeFrame(raw: Record<string, unknown>): Pick<ImportedTheme, 'backdrop' | 'layout'> {
  const backdrop = readBackdrop(raw.backdrop);
  const layout = readLayout(raw.layout);
  return { ...(backdrop ? { backdrop } : {}), ...(layout ? { layout } : {}) };
}

function themeMetadata({ description, preview: input, fonts: list }: Record<string, unknown>): Partial<ImportedTheme> {
  const preview = readPreview(input);
  const fonts = storedFonts(list);
  return { ...(typeof description === 'string' ? { description: description.slice(0, 200) } : {}),
    ...(preview ? { preview } : {}), ...(fonts.length ? { fonts } : {}) };
}

function readImported(input: unknown, context: StoreContext): ImportedTheme[] {
  if (!Array.isArray(input)) return [];
  // The import limit is not applied here: a cut on read would erase the rest at the next save.
  return input.flatMap(value => {
    const parsed = storedTheme(value, context);
    return parsed ? [parsed] : [];
  });
}

function storedMode(mode: unknown, defaults: AppearanceSettings): Pick<Stored, 'mode' | 'modeUnset'> {
  return isMode(mode) ? { mode } : { mode: defaults.mode, modeUnset: true };
}

export async function readSettings(context: StoreContext): Promise<Stored> {
  const { store, defaults, options } = context;
  const bytes = await store.read(settingsKey);
  const raw = (bytes && parseRecord(decodeUtf8(bytes))) || {};
  // Revalidate stored CSS because it can be hand-edited outside the service.
  const imported = readImported(raw.imported, context);
  return {
    theme: themeExists(raw.theme, imported, context) ? raw.theme : defaults.theme,
    ...storedMode(raw.mode, defaults),
    font: fontAllowed(raw.font, options) ? raw.font : defaults.font,
    accent: isAccent(raw.accent) ? raw.accent.toLowerCase() : null,
    imported,
  };
}

function card(id: string, name: string, builtIn: boolean,
  { description, preview, layout }: { description?: string; preview?: ThemeCard['preview']; layout?: ThemeCard['layout'] }): ThemeCard {
  return { id, name, builtIn, ...(description ? { description } : {}), ...(preview ? { preview } : {}), ...(layout ? { layout } : {}) };
}

/** A theme keeps the layout of the built-in it is layered on unless it sets its own. */
export function layeredLayout(theme: ImportedTheme | undefined, base: BuiltInTheme | undefined): ThemeLayout | undefined {
  return theme?.layout ?? base?.manifest.layout;
}

export function appearanceState(stored: Stored, { themes, options }: StoreContext): AppearanceState {
  const settings: Stored = { ...stored };
  delete settings.modeUnset;
  const builtIn = themes.map(({ id, manifest }) => card(id, manifest.name, true, manifest));
  const custom = settings.imported.map(theme => {
    const base = themes.find(item => item.id === theme.base);
    const sheets = base ? [base.css, theme.css] : [theme.css];
    const preview = theme.preview ?? previewFromCss(sheets, options);
    const layout = layeredLayout(theme, base);
    return card(theme.id, theme.name, false, { ...theme, preview, ...(layout ? { layout } : {}) });
  });
  return { ...settings, themes: [...builtIn, ...custom] };
}
