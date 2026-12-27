import type { ThemeTokenOverrides, TokenOverrides } from '../appearance.js';
import { utf8Bytes, validThemeToken, validThemeTokenName, type ThemeCssOptions } from '../css.js';
import { asRecord, type Scheme } from '../manifest.js';
import { resolveThemePackageLimits } from '../package-limits.js';
import type { Stored, StoreContext } from './storage.js';
import { refuse, themeExists } from './storage-rules.js';

const schemes = ['light', 'dark'] as const;

function readMode(input: unknown): Record<string, string> {
  return Object.fromEntries(Object.entries(asRecord(input) ?? {}).flatMap(([name, value]) =>
    typeof value === 'string' && validThemeToken(name, value) ? [[name, value]] : []));
}

function fits(layer: ThemeTokenOverrides, options: ThemeCssOptions): boolean {
  // Count the whole layer so repeated partial saves cannot grow it beyond a theme's CSS budget.
  return utf8Bytes(JSON.stringify(layer)) <= resolveThemePackageLimits(options.packageLimits).maxThemeCssBytes;
}

export function readTokenOverrides(input: unknown, exists: (id: string) => boolean, options: ThemeCssOptions): TokenOverrides {
  return Object.fromEntries(Object.entries(asRecord(input) ?? {}).flatMap(([id, value]) => {
    // Files may predate token overrides or may have been edited outside the service.
    if (!exists(id)) return [];
    const layer = asRecord(value);
    const clean = Object.fromEntries(schemes.map(mode => [mode, readMode(layer?.[mode])]));
    return hasTokens(clean) && fits(clean, options) ? [[id, clean]] : [];
  }));
}

function hasTokens(layer: ThemeTokenOverrides): boolean {
  return Object.values(layer).some(tokens => Object.keys(tokens).length);
}

function setToken(tokens: Map<string, string>, name: string, value: unknown): void {
  // Validate even reset keys so typos cannot be mistaken for successful edits.
  if (!validThemeTokenName(name)) return refuse('Choose a valid CSS token name.', 'css-invalid');
  if (value === null) {
    tokens.delete(name);
    return;
  }
  if (typeof value !== 'string' || !validThemeToken(name, value)) return refuse('Enter a valid CSS token value.', 'css-invalid');
  tokens.set(name, value.trim());
}

function writeLayer(stored: Stored, themeId: string, mode: Scheme, patch: Record<string, unknown>, options: ThemeCssOptions): void {
  const previous = Object.hasOwn(stored.tokenOverrides, themeId) ? stored.tokenOverrides[themeId] : undefined;
  const tokens = new Map(Object.entries(previous?.[mode] ?? {}));
  for (const [name, value] of Object.entries(patch)) setToken(tokens, name, value);
  const layer = { ...previous, [mode]: Object.fromEntries(tokens) };
  // Drop the empty record so a reset reveals the original theme values.
  if (!hasTokens(layer)) {
    delete stored.tokenOverrides[themeId];
    return;
  }
  if (!fits(layer, options)) return refuse('The saved tokens exceed the theme CSS size limit.', 'css-invalid');
  stored.tokenOverrides = { ...stored.tokenOverrides, [themeId]: layer };
}

export function applyTokenPatch(stored: Stored, input: Record<string, unknown>, context: StoreContext): void {
  const { themeId, mode, tokens } = input;
  // Keep appearance settings and token patches independent so callers cannot mix up their mode fields.
  if (Object.keys(input).some(key => !['themeId', 'mode', 'tokens'].includes(key))) return refuse('Send token changes separately.');
  if (!themeExists(themeId, stored.imported, context)) return refuse('Choose an available theme.', 'theme-not-found');
  if (tokens === null && mode === undefined) {
    delete stored.tokenOverrides[themeId];
    return;
  }
  if (mode !== 'light' && mode !== 'dark') return refuse('Choose light or dark for the token layer.', 'mode-invalid');
  const patch = asRecord(tokens);
  if (!patch) return refuse('Provide an object of CSS token changes.');
  writeLayer(stored, themeId, mode, patch, context.options);
}
