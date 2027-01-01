import { accentFields, parseAccent } from '../accent.js';
import { resolveThemePackageLimits } from '../package-limits.js';
import { afterSettled } from '@jini-ai/core/errors/idioms';
import { randomUUID } from 'node:crypto';
import { defaultAppearance, isMode, maxImportedThemes, type AppearanceSettings, type AppearanceState, type BuiltInTheme, type ImportedTheme } from '../appearance.js';
import { builtInFontFiles } from '../built-in.js';
import { validateThemeCss } from '../css.js';
import { asRecord, readManifest, type ThemeFont } from '../manifest.js';
import { imageMimeType, readBackdrop, type ThemeBackdrop } from '../images.js';
import { checkThemePackage, exportPackage, toBase64, type CheckedPackage, type ExportedTheme, type LookOptions } from '../package.js';
import { applyTokenPatch } from './token-overrides.js';
import { decodeFonts, decodeImages, readFonts, readImages } from './font-data.js';
import { appearanceState, awaitThemeReads, damagedKey, effectiveOverrides, fontAllowed, fontKey, imageKey, readSettings, refuse, layeredLayout, settingsKey, themeExists, themeFileKeys,
  type AppearanceStore, type StoreContext, type Stored } from './storage.js';

export { createAppearanceFileStore } from './file-store.js';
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
  /**
   * Wraps each read-modify-write, for a store shared between processes (for example a file lock).
   * Theme-file reads use the same lock to see a consistent revision of the settings and assets.
   */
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
  /** A theme's pictures as data: URLs, ready for `themeLook`; empty when it has none. */
  backdrop(input: Input): Promise<{ backdrop?: ThemeBackdrop }>;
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

function patchSettings(stored: Stored, input: Input, context: StoreContext): void {
  // The mode in a token patch identifies a layer and does not change the display mode.
  if ('themeId' in input || 'tokens' in input || 'reset' in input) return applyTokenPatch(stored, input, context);
  const { theme, mode } = input;
  if (theme !== undefined) stored.theme = themeExists(theme, stored.imported, context) ? theme : refuse('Unknown theme. Use appearance.get to list them.', 'theme-not-found');
  if (mode !== undefined) chooseMode(stored, mode);
  updateOverridePreference(stored, input.rememberThemeOverrides, context.defaults);
  patchOverrides(stored, input, context);
}

function updateOverridePreference(stored: Stored, value: unknown, defaults: AppearanceSettings): void {
  if (value === undefined) return;
  if (typeof value !== 'boolean') return refuse('Choose whether to remember theme overrides.');
  // Begin shared mode with the current look, and keep the remembered themes for when it is enabled again.
  if (stored.rememberThemeOverrides && !value) Object.assign(stored, effectiveOverrides(stored, defaults));
  stored.rememberThemeOverrides = value;
}

function readOverrideFont(font: Input['font'], context: StoreContext) {
  return fontAllowed(font, context.options) ? font : refuse('Choose a font from the appearance settings.', 'font-not-available');
}

function patchOverrides(stored: Stored, { font, accent, schemeAccents, resetThemeOverrides }: Input, context: StoreContext): void {
  if (schemeAccents !== undefined) accent = schemeAccents;
  switch (resetThemeOverrides) {
    case true: resetOverrides(stored, { font, accent }); break;
    case false:
    case undefined: break;
    default: return refuse('Reset theme overrides must be a boolean.');
  }
  if (font === undefined && accent === undefined) return;
  const overrides = effectiveOverrides(stored, context.defaults);
  if (font !== undefined) overrides.font = readOverrideFont(font, context);
  if (accent !== undefined) Object.assign(overrides, accentFields(readAccent(accent)));
  if (stored.rememberThemeOverrides) stored.overrides.set(stored.theme, overrides);
  else Object.assign(stored, overrides);
}

function resetOverrides(stored: Stored, { font, accent }: Input): void {
  if (!stored.rememberThemeOverrides) return refuse('Turn on theme overrides before resetting this theme.');
  if (font !== undefined || accent !== undefined) return refuse('Reset or set the theme’s overrides in one request.');
  stored.overrides.delete(stored.theme);
}

function readAccent(accent: unknown): ReturnType<typeof parseAccent> {
  if (accent === null || accent === '') return null;
  return parseAccent(accent) ?? refuse('Accent colour must be a hex colour such as #c6de4a.', 'accent-invalid');
}

async function nextThemeId(stored: Stored, context: StoreContext, makeId: () => string): Promise<string> {
  const value = makeId().replace(/[^a-z0-9]/gi, '').slice(0, 8).toLowerCase();
  const stem = 'custom-' + (value || randomUUID().slice(0, 8));
  let suffix = 2;
  let id = stem;
  while (themeExists(id, stored.imported, context) || await context.store.hasThemeFiles?.(id)) id = stem + '-' + suffix++;
  return id;
}

function uploadedPackage(input: unknown, options: LookOptions): CheckedPackage {
  const raw = asRecord(input);
  if (!raw) return refuse('A theme needs manifest.json and theme.css.');
  const limits = resolveThemePackageLimits(options.packageLimits);
  const manifest = readManifest(raw.manifest, limits);
  if (!manifest.ok) return refuse(manifest.error);
  const files = { ...decodeFonts(raw.fonts, limits), ...decodeImages(raw.images, limits) };
  const checked = checkThemePackage({ manifest: raw.manifest, css: raw.css, files }, options);
  return checked.ok ? checked.value : refuse(checked.error);
}

/** Stored pictures are named after the colour mode, never after the uploaded file. */
const storedImage = (scheme: 'light' | 'dark', source: string): string => `images/${scheme}${source.slice(source.lastIndexOf('.'))}`;

function packageRecord(id: string, base: string, { name, css, description, preview, fonts, backdrop, layout }: CheckedPackage): ImportedTheme {
  const files = fonts.map(({ family, weight, style }, index): ThemeFont => ({ family, weight, style, file: `fonts/${index}.woff2` }));
  const pictures = backdrop && { light: storedImage('light', backdrop.light), dark: storedImage('dark', backdrop.dark) };
  return { id, base, name, css, ...(description ? { description } : {}), ...(preview ? { preview } : {}), ...(files.length ? { fonts: files } : {}),
    ...(pictures ? { backdrop: pictures } : {}), ...(layout ? { layout } : {}) };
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
  return { id, layer: true, base: activeCustom(stored)?.base ?? stored.theme, name: name || 'Imported theme', css };
}

async function persistPackageFiles(store: Pick<AppearanceStore, 'write'>, theme: ImportedTheme, { fonts, images, backdrop }: CheckedPackage): Promise<void> {
  for (const [index, font] of fonts.entries()) await store.write(fontKey(theme.id, `fonts/${index}.woff2`), font.data);
  if (!backdrop || !theme.backdrop) return;
  for (const scheme of ['light', 'dark'] as const) {
    const source = images.find(image => image.file === backdrop[scheme])!;
    await store.write(imageKey(theme.id, theme.backdrop[scheme]), source.data);
  }
}

async function deleteThemeFiles(store: AppearanceStore, theme: ImportedTheme): Promise<Rollback> {
  const backups = await awaitThemeReads(themeFileKeys(theme).map(async key => ({ key, bytes: (await store.read(key))?.slice() })));
  const restore = async (): Promise<void> => {
    // Keep the original removal or settings error if restoration also encounters a storage fault.
    await Promise.allSettled(backups.map(async ({ key, bytes }) => {
      if (bytes) await store.write(key, bytes);
    }));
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

type Pictures = { backdrop: ThemeBackdrop; files: Readonly<Record<string, Uint8Array>> };

/** A built-in's files live with the host; its pictures are used only when it hands over their bytes. */
function builtInPictures({ manifest, images }: BuiltInTheme): Pictures | undefined {
  const backdrop = readBackdrop(manifest.backdrop);
  return backdrop && images?.[backdrop.light] && images[backdrop.dark] ? { backdrop, files: images } : undefined;
}

/** A theme keeps the pictures of the built-in it is layered on unless it brings its own. */
async function customPictures(context: StoreContext, theme: ImportedTheme, base: BuiltInTheme | undefined): Promise<Pictures | undefined> {
  if (theme.backdrop) return { backdrop: theme.backdrop, files: await readImages(context.store, theme) };
  return base && builtInPictures(base);
}

function exportLook(stored: Stored, custom: ImportedTheme | undefined, base: BuiltInTheme | undefined,
  pictures: Pictures | undefined): Parameters<typeof exportPackage>[0] {
  const layout = layeredLayout(custom, base);
  const frame = { ...(pictures ? { backdrop: pictures.backdrop } : {}), ...(layout ? { layout } : {}) };
  if (custom) {
    const sheets = base ? [base.css, custom.css] : [custom.css];
    return { ...custom, ...frame, sheets, look: stored };
  }
  if (!base) return refuse('Provide a built-in theme before exporting the default look.', 'theme-not-found');
  const { backdrop: _listed, ...manifest } = base.manifest;
  return { ...manifest, ...frame, sheets: [base.css], look: stored };
}

function exportImages(pictures: Pictures | undefined): { images?: Record<string, string> } {
  if (!pictures) return {};
  const { backdrop, files } = pictures;
  return { images: Object.fromEntries([backdrop.light, backdrop.dark].map(path => [path, toBase64(files[path]!)])) };
}

function limitedPackage(look: Parameters<typeof exportPackage>[0], options: LookOptions): ReturnType<typeof exportPackage> {
  try {
    return exportPackage(look, options);
  } catch (error) {
    if (error instanceof RangeError && 'code' in error && error.code === 'export-too-large') return refuse(error.message, 'export-too-large');
    throw error;
  }
}

async function exportActive(context: StoreContext): Promise<ExportedTheme> {
  const stored = await readSettings(context);
  const custom = activeCustom(stored);
  const base = context.themes.find(item => item.id === (custom?.base ?? stored.theme));
  const pictures = custom ? await customPictures(context, custom, base) : base && builtInPictures(base);
  const look = exportLook({ ...stored, ...effectiveOverrides(stored, context.defaults) }, custom, base, pictures);
  const fonts = await exportFonts(context, custom, base);
  return { ...limitedPackage({ ...look, fonts: fonts.manifest }, context.options), fonts: fonts.files, ...exportImages(pictures) };
}

async function exportFonts(context: StoreContext, custom: ImportedTheme | undefined, base: BuiltInTheme | undefined) {
  // A package with its own font files supplies the faces for its layer.
  if (custom?.fonts?.length) return { manifest: custom.fonts, files: await readFonts(context.store, custom) };
  const fonts = builtInFontFiles(base);
  return {
    manifest: fonts.map(({ data: _data, ...font }) => font),
    files: Object.fromEntries(fonts.map(({ file, data }) => [file, toBase64(data)])),
  };
}

async function themePictures(context: StoreContext, id: unknown): Promise<Pictures | undefined> {
  const custom = (await readSettings(context)).imported.find(item => item.id === id);
  if (custom) return customPictures(context, custom, context.themes.find(item => item.id === custom.base));
  const builtIn = context.themes.find(item => item.id === id);
  return builtIn ? builtInPictures(builtIn) : refuse('That theme was removed.', 'theme-not-found');
}

async function themeBackdrop(context: StoreContext, input: Input): Promise<{ backdrop?: ThemeBackdrop }> {
  const pictures = await themePictures(context, input.id);
  if (!pictures) return {};
  const { backdrop, files } = pictures;
  const dataUrl = (path: string): string => `data:${imageMimeType(path)};base64,${toBase64(files[path]!)}`;
  return { backdrop: { light: dataUrl(backdrop.light), dark: dataUrl(backdrop.dark) } };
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
    const { modeUnset, damaged, overrides, ...settings } = stored;
    // If this copy fails, the save fails too, so the only copy is never overwritten.
    if (damaged) await context.store.write(damagedKey(damaged), damaged);
    const saved = modeUnset && context.options.keepModeUnset ? { ...settings, mode: undefined } : settings;
    await context.store.write(settingsKey, new TextEncoder().encode(JSON.stringify({ ...saved, overrides: Object.fromEntries(overrides) })));
  } catch (error) {
    await rollback?.();
    throw error;
  }
}

function discardCandidateFiles(store: AppearanceStore, candidate: ImportedTheme): Rollback {
  return async () => {
    // Cleanup must not hide the original storage failure. Removing an absent key is harmless.
    await Promise.allSettled(themeFileKeys(candidate).map(async key => store.remove(key)));
  };
}

type Lock = NonNullable<AppearanceOptions['lock']>;

function createStoreQueue(lock: Lock = run => run()): Lock {
  // Serialize read/modify/write for one service instance; atomic writes alone do not prevent lost updates.
  // Theme file reads must see the same stored revision as their settings lookup.
  let previous: Promise<unknown> = Promise.resolve();
  return work => {
    const result = previous.then(() => lock(work));
    previous = afterSettled({ promise: result });
    return result;
  };
}

function createMutator(context: StoreContext, run: Lock) {
  return (change: Change, { signal }: CallOptions): Promise<AppearanceState> => run(async () => {
    signal?.throwIfAborted();
    const stored = await readSettings(context);
    signal?.throwIfAborted();
    const rollback = await change(stored);
    await saveSettings(context, stored, rollback);
    return appearanceState(stored, context);
  });
}

function checkThemeName(stored: Stored, name: string, { options }: StoreContext): void {
  if (!options.uniqueThemeNames) return;
  if (stored.imported.some(item => item.name.toLowerCase() === name.toLowerCase())) {
    refuse('A theme with that name already exists. Choose another name.', 'theme-name-taken');
  }
}

function importAction(context: StoreContext, input: Input, makeId: () => string): Change {
  return async (stored): Promise<void | Rollback> => {
    const { maxImportedThemes: limit = maxImportedThemes } = context.options;
    if (stored.imported.length >= limit) return refuse('Remove an imported theme before adding another.', 'theme-limit');
    const id = await nextThemeId(stored, context, makeId);
    if (input.package === undefined) {
      const pasted = pastedRecord(input, stored, id, context);
      checkThemeName(stored, pasted.name, context);
      return registerTheme(stored, pasted);
    }
    const checked = uploadedPackage(input.package, context.options);
    checkThemeName(stored, checked.name, context);
    const theme = packageRecord(id, context.defaults.theme, checked);
    if (context.store.publishTheme && themeFileKeys(theme).length) {
      const rollback = await context.store.publishTheme(id, stage => persistPackageFiles(stage, theme, checked));
      registerTheme(stored, theme);
      return rollback;
    }
    const rollback = discardCandidateFiles(context.store, theme);
    try {
      await persistPackageFiles(context.store, theme, checked);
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
    const restore = await deleteThemeFiles(context.store, removed);
    stored.imported.splice(index, 1);
    stored.overrides.delete(removed.id);
    delete stored.tokenOverrides[removed.id];
    // Back to what it was layered on. A theme is only read while its base exists.
    if (stored.theme === removed.id) stored.theme = removed.base;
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
  if (!options?.themes?.[0]) throw new TypeError('Provide at least one built-in theme.');
  const { themes, randomId = randomUUID } = options;
  const defaults = { ...defaultAppearance, theme: themes[0].id };
  const context = { store, options, themes, defaults };
  checkThemeLimit(options.maxImportedThemes);
  const run = createStoreQueue(options.lock);
  const mutate = createMutator(context, run);
  return {
    get: async () => {
      const stored = await readSettings(context);
      const state = appearanceState(stored, context);
      if (stored.damaged) {
        state.settingsError = 'appearance.json is damaged. Using defaults. The next save will keep a copy of the damaged file.';
      }
      return state;
    },
    set: (input, call = {}) => mutate(stored => patchSettings(stored, input, context), call),
    migrateMode: (input, call = {}) => mutate(migrateModeAction(input), call),
    importTheme: (input, call = {}) => mutate(importAction(context, input, randomId), call),
    remove: (input, call = {}) => mutate(removeAction(context, input), call),
    fonts: input => run(() => listFonts(context, input)),
    backdrop: input => run(() => themeBackdrop(context, input)),
    exportActive: () => run(() => exportActive(context)),
  };
}
