import { resolveThemePackageLimits } from '../package-limits.js';
import { afterSettled } from '@jini-ai/core/errors/idioms';
import { randomUUID } from 'node:crypto';
import { defaultAppearance, isAccent, isMode, maxImportedThemes, type AppearanceSettings, type AppearanceState, type BuiltInTheme, type ImportedTheme } from '../appearance.js';
import { validateThemeCss } from '../css.js';
import { asRecord, readManifest, type ThemeFont } from '../manifest.js';
import { checkThemePackage, exportPackage, type CheckedPackage, type ExportedTheme, type LookOptions } from '../package.js';
import { decodeFonts, readFonts } from './font-data.js';
import { appearanceState, fontAllowed, fontKey, readSettings, refuse, settingsKey, themeExists,
  type AppearanceStore, type StoreContext, type Stored } from './storage.js';

export { createAppearanceToolRegistrations } from './tools.js';
export type { AppearanceStore } from './storage.js';

export type AppearanceOptions = LookOptions & {
  /** Built-ins supplied by the host, in display order. The first is the default. */
  themes: readonly [BuiltInTheme, ...BuiltInTheme[]];
  /** The default is a UUID. Injected sources are still checked for collisions. */
  randomId?: () => string;
  /** How many imported themes `importTheme` allows (default 20). Stored themes above it are kept. */
  maxImportedThemes?: number;
  /** Refuse an import whose name (ignoring case) is already used by an imported theme. */
  uniqueThemeNames?: boolean;
  /** Leave the color mode out of the settings file until the user or `migrateMode` chooses one. */
  keepModeUnset?: boolean;
  /** Wraps each read-modify-write, for a store shared between processes (for example a file lock). */
  lock?: <T>(run: () => Promise<T>) => Promise<T>;
};
type Input = Record<string, unknown>;
type CallOptions = { signal?: AbortSignal };
type StoredFont = Omit<ThemeFont, 'file'> & { data: string };

export interface AppearanceService {
  get(): Promise<AppearanceState>;
  set(input: Input, options?: CallOptions): Promise<AppearanceState>;
  /** Adopt a color mode saved elsewhere. Does nothing once the settings file has one. */
  migrateMode(input: Input, options?: CallOptions): Promise<AppearanceState>;
  importTheme(input: Input, options?: CallOptions): Promise<AppearanceState>;
  remove(input: Input, options?: CallOptions): Promise<AppearanceState>;
  exportActive(): Promise<ExportedTheme>;
  fonts(input: Input): Promise<{ fonts: StoredFont[] }>;
}

function chooseMode(stored: Stored, mode: unknown): void {
  stored.mode = isMode(mode) ? mode : refuse('Color mode must be light, dark or system.', 'mode-invalid');
  delete stored.modeUnset;
}

function migrateModeAction({ mode }: Input): Change {
  return stored => {
    if (!isMode(mode)) return refuse('Color mode must be light, dark or system.', 'mode-invalid');
    if (stored.modeUnset) chooseMode(stored, mode);
  };
}

function patchSettings(stored: Stored, { theme, mode, font, accent }: Input, context: StoreContext): void {
  if (theme !== undefined) stored.theme = themeExists(theme, stored.imported, context) ? theme : refuse('Unknown design system. Use appearance.get to list them.', 'theme-not-found');
  if (mode !== undefined) chooseMode(stored, mode);
  if (font !== undefined) stored.font = fontAllowed(font, context.options) ? font : refuse('Choose a font from the appearance settings.', 'font-not-available');
  if (accent !== undefined) stored.accent = readAccent(accent);
}

function readAccent(accent: unknown): string | null {
  if (accent === null || accent === '') return null;
  return isAccent(accent) ? accent.toLowerCase() : refuse('Accent colour must be a hex colour such as #c6de4a.', 'accent-invalid');
}

function nextThemeId(stored: Stored, context: StoreContext, makeId: () => string): string {
  const value = makeId().replace(/[^a-z0-9]/gi, '').slice(0, 8).toLowerCase();
  const stem = 'custom-' + (value || randomUUID().slice(0, 8));
  let suffix = 2;
  let id = stem;
  while (themeExists(id, stored.imported, context)) id = stem + '-' + suffix++;
  return id;
}

function uploadedPackage(input: unknown, options: LookOptions): CheckedPackage {
  const raw = asRecord(input);
  if (!raw) return refuse('A design system needs manifest.json and theme.css.');
  const limits = resolveThemePackageLimits(options.packageLimits);
  const manifest = readManifest(raw.manifest, limits);
  if (!manifest.ok) return refuse(manifest.error);
  const checked = checkThemePackage({ manifest: raw.manifest, css: raw.css, files: decodeFonts(raw.fonts, limits) }, options);
  return checked.ok ? checked.value : refuse(checked.error);
}

function packageRecord(id: string, base: string, { name, css, description, preview, fonts }: CheckedPackage): ImportedTheme {
  const files = fonts.map(({ family, weight, style }, index): ThemeFont => ({ family, weight, style, file: `fonts/${index}.woff2` }));
  return { id, base, name, css, ...(description ? { description } : {}), ...(preview ? { preview } : {}), ...(files.length ? { fonts: files } : {}) };
}

function activeCustom(stored: Stored): ImportedTheme | undefined {
  return stored.imported.find(item => item.id === stored.theme);
}

function pastedRecord(input: Input, stored: Stored, id: string, context: StoreContext): ImportedTheme {
  const css = typeof input.css === 'string' ? input.css : '';
  const checked = validateThemeCss(css, context.options);
  if (!checked.ok) return refuse(checked.error, 'css-invalid');
  const name = typeof input.name === 'string' ? input.name.trim().slice(0, 60) : '';
  // Pasted CSS is a layer on the active built-in. A whole package uses the host default.
  return { id, base: activeCustom(stored)?.base ?? stored.theme, name: name || 'Imported theme', css };
}

async function persistPackageFonts(store: AppearanceStore, id: string, fonts: CheckedPackage['fonts']): Promise<void> {
  for (const [index, font] of fonts.entries()) await store.write(fontKey(id, `fonts/${index}.woff2`), font.data);
}

async function deleteFonts(store: AppearanceStore, theme: ImportedTheme): Promise<Rollback> {
  const backups = await Promise.all((theme.fonts ?? []).map(async font => {
    const key = fontKey(theme.id, font.file);
    return { key, bytes: (await store.read(key))?.slice() };
  }));
  const restore = async (): Promise<void> => {
    // Keep the original removal or settings error if restoration also encounters a storage fault.
    await Promise.allSettled(backups.flatMap(({ key, bytes }) => bytes ? [store.write(key, bytes)] : []));
  };
  try {
    for (const { key } of backups) await store.remove(key);
  } catch (error) {
    await restore();
    throw error;
  }
  return restore;
}

function registerTheme(stored: Stored, theme: ImportedTheme): void {
  stored.imported.push(theme);
  stored.theme = theme.id;
}

function exportLook(stored: Stored, context: StoreContext, custom: ImportedTheme | undefined): Parameters<typeof exportPackage>[0] {
  const base = context.themes.find(item => item.id === (custom?.base ?? stored.theme));
  if (custom) {
    const sheets = base ? [base.css, custom.css] : [custom.css];
    return { ...custom, sheets, look: stored };
  }
  if (!base) return refuse('Provide a built-in design system before exporting the default look.', 'theme-not-found');
  return { ...base.manifest, sheets: [base.css], look: stored, fonts: [] };
}

async function exportActive(context: StoreContext): Promise<ExportedTheme> {
  const stored = await readSettings(context);
  const custom = activeCustom(stored);
  const look = exportLook(stored, context, custom);
  let result: ReturnType<typeof exportPackage>;
  try {
    result = exportPackage(look, context.options);
  } catch (error) {
    if (error instanceof RangeError && 'code' in error && error.code === 'export-too-large') return refuse(error.message, 'export-too-large');
    throw error;
  }
  return { ...result, fonts: custom ? await readFonts(context.store, custom) : {} };
}

async function listFonts(context: StoreContext, input: Input): Promise<{ fonts: StoredFont[] }> {
  const theme = (await readSettings(context)).imported.find(item => item.id === input.id);
  if (!theme) return refuse('That theme was removed.', 'theme-not-found');
  const encoded = await readFonts(context.store, theme);
  return { fonts: (theme.fonts ?? []).map(({ file, family, style, weight }) => ({ family, style, weight, data: encoded[file]! })) };
}

type Rollback = () => Promise<void>;
type Change = (stored: Stored) => void | Promise<void | Rollback>;

async function saveSettings(context: StoreContext, stored: Stored, rollback: void | Rollback): Promise<void> {
  try {
    const { modeUnset, ...settings } = stored;
    const saved = modeUnset && context.options.keepModeUnset ? { ...settings, mode: undefined } : settings;
    await context.store.write(settingsKey, new TextEncoder().encode(JSON.stringify(saved)));
  } catch (error) {
    await rollback?.();
    throw error;
  }
}

function discardCandidateFonts(store: AppearanceStore, candidate: ImportedTheme): Rollback {
  return async () => {
    // Cleanup must not hide the original storage failure. Removing an absent key is harmless.
    await Promise.allSettled((candidate.fonts ?? []).map(font => store.remove(fontKey(candidate.id, font.file))));
  };
}

type Lock = NonNullable<AppearanceOptions['lock']>;

function createMutator(context: StoreContext, lock: Lock = run => run()) {
  // Serialize read/modify/write for one service instance; atomic writes alone do not prevent lost updates.
  let previous: Promise<unknown> = Promise.resolve();
  return (change: Change, { signal }: CallOptions): Promise<AppearanceState> => {
    const result = previous.then(() => lock(async () => {
      signal?.throwIfAborted();
      const stored = await readSettings(context);
      signal?.throwIfAborted();
      const rollback = await change(stored);
      await saveSettings(context, stored, rollback);
      return appearanceState(stored, context);
    }));
    previous = afterSettled({ promise: result });
    return result;
  };
}

function checkThemeName(stored: Stored, name: string, { options }: StoreContext): void {
  if (!options.uniqueThemeNames) return;
  if (stored.imported.some(item => item.name.toLowerCase() === name.toLowerCase())) {
    refuse('A design system with that name already exists. Choose another name.', 'theme-name-taken');
  }
}

function importAction(context: StoreContext, input: Input, makeId: () => string): Change {
  return async (stored): Promise<void | Rollback> => {
    const { maxImportedThemes: limit = maxImportedThemes } = context.options;
    if (stored.imported.length >= limit) return refuse('Remove an imported theme before adding another.', 'theme-limit');
    const id = nextThemeId(stored, context, makeId);
    if (input.package === undefined) {
      const pasted = pastedRecord(input, stored, id, context);
      checkThemeName(stored, pasted.name, context);
      return registerTheme(stored, pasted);
    }
    const checked = uploadedPackage(input.package, context.options);
    checkThemeName(stored, checked.name, context);
    const theme = packageRecord(id, context.defaults.theme, checked);
    const rollback = discardCandidateFonts(context.store, theme);
    try {
      await persistPackageFonts(context.store, id, checked.fonts);
    } catch (error) {
      await rollback();
      throw error;
    }
    registerTheme(stored, theme);
    return rollback;
  };
}

function removeAction(context: StoreContext, input: Input): Change {
  return async (stored): Promise<Rollback> => {
    const index = stored.imported.findIndex(item => item.id === input.id);
    if (index < 0) return refuse('That theme was already removed.', 'theme-not-found');
    const removed = stored.imported[index]!;
    // Delete owned files before publishing settings that forget their keys.
    const restore = await deleteFonts(context.store, removed);
    stored.imported.splice(index, 1);
    if (stored.theme === removed.id) stored.theme = context.defaults.theme;
    return restore;
  };
}

function checkThemeLimit(limit: number | undefined): void {
  if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 0)) {
    throw new RangeError('maxImportedThemes must be a nonnegative safe integer.');
  }
}

/** Per-install appearance state. Use one instance per store to serialize mutations. */
export function createAppearance(store: AppearanceStore, options: AppearanceOptions): AppearanceService {
  if (!options?.themes?.[0]) throw new TypeError('Provide at least one built-in design system.');
  const { themes, randomId = randomUUID } = options;
  const defaults = { ...defaultAppearance, theme: themes[0].id };
  const context = { store, options, themes, defaults };
  checkThemeLimit(options.maxImportedThemes);
  const mutate = createMutator(context, options.lock);
  return {
    get: async () => appearanceState(await readSettings(context), context),
    set: (input, call = {}) => mutate(stored => patchSettings(stored, input, context), call),
    migrateMode: (input, call = {}) => mutate(migrateModeAction(input), call),
    importTheme: (input, call = {}) => mutate(importAction(context, input, randomId), call),
    remove: (input, call = {}) => mutate(removeAction(context, input), call),
    fonts: input => listFonts(context, input),
    exportActive: () => exportActive(context),
  };
}
