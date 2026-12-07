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
  themes?: readonly BuiltInTheme[];
  /** The default is a UUID. Injected sources are still checked for collisions. */
  randomId?: () => string;
};
type Input = Record<string, unknown>;
type CallOptions = { signal?: AbortSignal };
type StoredFont = Omit<ThemeFont, 'file'> & { data: string };

export interface AppearanceService {
  get(): Promise<AppearanceState>;
  set(input: Input, options?: CallOptions): Promise<AppearanceState>;
  importTheme(input: Input, options?: CallOptions): Promise<AppearanceState>;
  remove(input: Input, options?: CallOptions): Promise<AppearanceState>;
  exportActive(): Promise<ExportedTheme>;
  fonts(input: Input): Promise<{ fonts: StoredFont[] }>;
}

function patchSettings(stored: Stored, { theme, mode, font, accent }: Input, context: StoreContext): void {
  if (theme !== undefined) stored.theme = themeExists(theme, stored.imported, context) ? theme : refuse('Unknown design system. Use appearance.get to list them.');
  if (mode !== undefined) stored.mode = isMode(mode) ? mode : refuse('Color mode must be light, dark or system.');
  if (font !== undefined) stored.font = fontAllowed(font, context.options) ? font : refuse('Choose a font from the appearance settings.');
  if (accent !== undefined) stored.accent = readAccent(accent);
}

function readAccent(accent: unknown): string | null {
  if (accent === null || accent === '') return null;
  return isAccent(accent) ? accent.toLowerCase() : refuse('Accent colour must be a hex colour such as #c6de4a.');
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
  const manifest = readManifest(raw.manifest);
  if (!manifest.ok) return refuse(manifest.error);
  const checked = checkThemePackage({ manifest: manifest.value, css: raw.css, files: decodeFonts(raw.fonts) }, options);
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
  if (!checked.ok) return refuse(checked.error);
  const name = typeof input.name === 'string' ? input.name.trim().slice(0, 60) : '';
  // Pasted CSS is a layer on the active built-in. A whole package uses the host default.
  return { id, base: activeCustom(stored)?.base ?? stored.theme, name: name || 'Imported theme', css };
}

async function persistPackageFonts(store: AppearanceStore, id: string, fonts: CheckedPackage['fonts']): Promise<void> {
  for (const [index, font] of fonts.entries()) await store.write(fontKey(id, `fonts/${index}.woff2`), font.data);
}

async function deleteFonts(store: AppearanceStore, theme: ImportedTheme): Promise<void> {
  for (const font of theme.fonts ?? []) await store.remove(fontKey(theme.id, font.file));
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
  if (!base) return refuse('Provide a built-in design system before exporting the default look.');
  return { ...base.manifest, sheets: [base.css], look: stored, fonts: [] };
}

async function exportActive(context: StoreContext): Promise<ExportedTheme> {
  const stored = await readSettings(context);
  const custom = activeCustom(stored);
  const result = exportPackage(exportLook(stored, context, custom), context.options);
  return { ...result, fonts: custom ? await readFonts(context.store, custom) : {} };
}

async function listFonts(context: StoreContext, input: Input): Promise<{ fonts: StoredFont[] }> {
  const theme = (await readSettings(context)).imported.find(item => item.id === input.id);
  if (!theme) return refuse('That theme was removed.');
  const encoded = await readFonts(context.store, theme);
  return { fonts: (theme.fonts ?? []).map(({ file, family, style, weight }) => ({ family, style, weight, data: encoded[file]! })) };
}

type Rollback = () => Promise<void>;
type Change = (stored: Stored) => void | Promise<void | Rollback>;

async function saveSettings(context: StoreContext, stored: Stored, rollback: void | Rollback): Promise<void> {
  try {
    await context.store.write(settingsKey, new TextEncoder().encode(JSON.stringify(stored)));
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

function createMutator(context: StoreContext) {
  // Serialize read/modify/write for one service instance; atomic writes alone do not prevent lost updates.
  let previous: Promise<unknown> = Promise.resolve();
  return (change: Change, { signal }: CallOptions): Promise<AppearanceState> => {
    const result = previous.then(async () => {
      signal?.throwIfAborted();
      const stored = await readSettings(context);
      signal?.throwIfAborted();
      const rollback = await change(stored);
      await saveSettings(context, stored, rollback);
      return appearanceState(stored, context);
    });
    previous = afterSettled({ promise: result });
    return result;
  };
}

function importAction(context: StoreContext, input: Input, makeId: () => string): Change {
  return async (stored): Promise<void | Rollback> => {
    if (stored.imported.length >= maxImportedThemes) return refuse('Remove an imported theme before adding another.');
    const id = nextThemeId(stored, context, makeId);
    if (input.package === undefined) return registerTheme(stored, pastedRecord(input, stored, id, context));
    const checked = uploadedPackage(input.package, context.options);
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

function removeAction(context: StoreContext, input: Input) {
  return async (stored: Stored): Promise<void> => {
    const index = stored.imported.findIndex(item => item.id === input.id);
    if (index < 0) return refuse('That theme was already removed.');
    const removed = stored.imported[index]!;
    // Delete owned files before publishing settings that forget their keys.
    await deleteFonts(context.store, removed);
    stored.imported.splice(index, 1);
    if (stored.theme === removed.id) stored.theme = context.defaults.theme;
  };
}

/** Per-install appearance state. Use one instance per store to serialize mutations. */
export function createAppearance(store: AppearanceStore, options: AppearanceOptions = {}): AppearanceService {
  const { themes = [], randomId = randomUUID } = options;
  const defaults = { ...defaultAppearance, theme: themes[0]?.id ?? defaultAppearance.theme };
  const context = { store, options, themes, defaults };
  const mutate = createMutator(context);
  return {
    get: async () => appearanceState(await readSettings(context), context),
    set: (input, call = {}) => mutate(stored => patchSettings(stored, input, context), call),
    importTheme: (input, call = {}) => mutate(importAction(context, input, randomId), call),
    remove: (input, call = {}) => mutate(removeAction(context, input), call),
    fonts: input => listFonts(context, input),
    exportActive: () => exportActive(context),
  };
}
