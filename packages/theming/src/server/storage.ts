import { accentFields, parseAccent } from '../accent.js';
import { createHash } from 'node:crypto';
import { isMode, type AppearanceSettings, type AppearanceState, type BuiltInTheme, type FontChoice, type ImportedTheme, type ThemeCard, type TokenOverrides } from '../appearance.js';
import { decodeUtf8, validateThemeCss, type ThemeCssOptions } from '../css.js';
import { readBackdrop, readLayout, type ThemeLayout } from '../images.js';
import { asRecord, isThemeFont, readPreview, type ThemeFont } from '../manifest.js';
import { readTokenOverrides } from '../token-overrides.js';
import { themeExists } from './storage-rules.js';
export { refuse, themeExists } from './storage-rules.js';
import { previewFromCss } from '../package.js';

export type AppearanceStore = {
  hasThemeFiles?(id: string): Promise<boolean>;
  publishTheme?(id: string, write: (stage: Pick<AppearanceStore, 'write'>) => Promise<void>): Promise<() => Promise<void>>;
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
type ThemeOverrides = Pick<AppearanceSettings, 'font' | 'accent' | 'schemeAccents'>;
export type Stored = AppearanceSettings & {
  imported: ImportedTheme[];
  modeUnset?: true;
  /** The bytes of a settings file that could not be read. Never persisted inside the settings or returned. */
  damaged?: Uint8Array;
  rememberThemeOverrides: boolean;
  overrides: Map<string, ThemeOverrides>;
  tokenOverrides: TokenOverrides;
};
export const settingsKey = 'appearance.json';
/** Named by content, so a later damaged file never replaces the copy of an earlier one. */
export const damagedKey = (bytes: Uint8Array): string => `appearance.damaged-${createHash('sha256').update(bytes).digest('hex')}.json`;
export const fontKey = (id: string, file: string): string => `appearance-fonts/${id}/${file.slice('fonts/'.length)}`;
export const imageKey = (id: string, file: string): string => `appearance-images/${id}/${file.slice('images/'.length)}`;

/** Every stored file an imported theme owns. */
export function themeFileKeys({ id, fonts = [], backdrop }: ImportedTheme): string[] {
  const images = new Set(backdrop ? [backdrop.light, backdrop.dark] : []);
  return [...fonts.map(font => fontKey(id, font.file)), ...[...images].map(file => imageKey(id, file))];
}
const customId = /^custom-[\w-]{1,40}$/;

export function parseRecord(text: string | undefined): Record<string, unknown> | undefined {
  if (text === undefined) return undefined;
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { return undefined; }
  return asRecord(parsed);
}

export function fontAllowed(font: unknown, options: StoreContext['options']): font is string {
  return font === 'theme' || !!options.fontChoices?.some(item => item.id === font);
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
  return { id, name, base, css, ...(raw.layer === true ? { layer: true } : {}), ...themeMetadata(raw), ...themeFrame(raw) };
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

function readOverrides(raw: Record<string, unknown>, context: StoreContext): ThemeOverrides {
  return {
    font: fontAllowed(raw.font, context.options) ? raw.font : context.defaults.font,
    ...accentFields(parseAccent(raw.schemeAccents ?? raw.accent)),
  };
}

function themeOverrides(raw: unknown, stored: Stored, context: StoreContext): Map<string, ThemeOverrides> {
  const entries = asRecord(raw);
  if (!entries) {
    // Before overrides were stored separately, the saved font and accent described the active theme.
    return new Map([[stored.theme, { font: stored.font, accent: stored.accent, schemeAccents: stored.schemeAccents ?? null }]]);
  }
  const result = new Map<string, ThemeOverrides>();
  for (const [id, value] of Object.entries(entries)) {
    const entry = asRecord(value);
    if (entry && themeExists(id, stored.imported, context)) result.set(id, readOverrides(entry, context));
  }
  return result;
}

export function effectiveOverrides(stored: Stored, defaults: AppearanceSettings): ThemeOverrides {
  if (!stored.rememberThemeOverrides) return { font: stored.font, accent: stored.accent, schemeAccents: stored.schemeAccents ?? null };
  return stored.overrides.get(stored.theme) ?? { font: defaults.font, accent: defaults.accent, schemeAccents: defaults.schemeAccents ?? null };
}

export async function readSettings(context: StoreContext): Promise<Stored> {
  const { store, defaults } = context;
  const bytes = await store.read(settingsKey);
  const record = bytes && parseRecord(decodeUtf8(bytes));
  // Defaults keep the screen usable; the next save copies the unreadable bytes aside first.
  const damaged = bytes && !record ? bytes.slice() : undefined;
  const raw = record ?? {};
  // Revalidate stored CSS because it can be hand-edited outside the service.
  const imported = readImported(raw.imported, context);
  const stored: Stored = {
    ...(damaged ? { damaged } : {}),
    theme: themeExists(raw.theme, imported, context) ? raw.theme : defaults.theme,
    ...storedMode(raw.mode, defaults),
    ...readOverrides(raw, context),
    imported,
    rememberThemeOverrides: raw.rememberThemeOverrides !== false,
    overrides: new Map(),
    tokenOverrides: readTokenOverrides(raw.tokenOverrides, id => themeExists(id, imported, context), context.options),
  };
  stored.overrides = themeOverrides(raw.overrides, stored, context);
  return stored;
}

function card(id: string, name: string, builtIn: boolean,
  { description, preview, layout }: { description?: string; preview?: ThemeCard['preview']; layout?: ThemeCard['layout'] }): ThemeCard {
  return { id, name, builtIn, ...(description ? { description } : {}), ...(preview ? { preview } : {}), ...(layout ? { layout } : {}) };
}

/** A theme keeps the layout of the built-in it is layered on unless it sets its own. */
export function layeredLayout(theme: ImportedTheme | undefined, base: BuiltInTheme | undefined): ThemeLayout | undefined {
  return theme?.layout ?? base?.manifest.layout;
}

export function appearanceState(stored: Stored, context: StoreContext): AppearanceState {
  const { themes, options, defaults } = context;
  // These three are how the stored file is read, not settings a caller gets back.
  const settings: Omit<Stored, 'overrides'> & Partial<Pick<Stored, 'overrides'>> = { ...stored };
  delete settings.modeUnset;
  delete settings.damaged;
  delete settings.overrides;
  const look = effectiveOverrides(stored, defaults);
  const builtIn = themes.map(({ id, manifest }) => card(id, manifest.name, true, manifest));
  const custom = settings.imported.map(theme => {
    const base = themes.find(item => item.id === theme.base);
    const sheets = base ? [base.css, theme.css] : [theme.css];
    const preview = theme.preview ?? previewFromCss(sheets, options);
    const layout = layeredLayout(theme, base);
    return card(theme.id, theme.name, false, { ...theme, preview, ...(layout ? { layout } : {}) });
  });
  return { ...settings, ...look, themes: [...builtIn, ...custom] };
}
