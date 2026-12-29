import { validThemeToken, validThemeTokenName, type ThemeCssOptions } from '../css.js';
import { asRecord, type Scheme } from '../manifest.js';
import { fitsTokenOverrides, hasTokens } from '../token-overrides.js';
import type { Stored, StoreContext } from './storage.js';
import { refuse, themeExists } from './storage-rules.js';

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
  const layer = { ...previous };
  if (tokens.size) layer[mode] = Object.fromEntries(tokens);
  else delete layer[mode];
  // Drop the empty record so a reset reveals the original theme values.
  if (!hasTokens(layer)) {
    delete stored.tokenOverrides[themeId];
    return;
  }
  if (!fitsTokenOverrides(layer, options)) return refuse('The saved tokens exceed the theme CSS size limit.', 'css-invalid');
  stored.tokenOverrides = { ...stored.tokenOverrides, [themeId]: layer };
}

export function applyTokenPatch(stored: Stored, input: Record<string, unknown>, context: StoreContext): void {
  const { themeId, mode, tokens, reset } = input;
  // Keep appearance settings and token patches independent so callers cannot mix up their mode fields.
  if (Object.keys(input).some(key => !['themeId', 'mode', 'tokens', 'reset'].includes(key))) return refuse('Send token changes separately.');
  if (!themeExists(themeId, stored.imported, context)) return refuse('Choose an available theme.', 'theme-not-found');
  if (tokens === null && mode === undefined && reset === undefined) {
    delete stored.tokenOverrides[themeId];
    return;
  }
  if (mode !== 'light' && mode !== 'dark') return refuse('Choose light or dark for the token layer.', 'mode-invalid');
  applyModePatch(stored, themeId, mode, input, context.options);
}

function applyModePatch(stored: Stored, id: string, mode: Scheme, input: Record<string, unknown>, options: ThemeCssOptions): void {
  const { tokens, reset } = input;
  // A full reset clears both layers. The supplied mode identifies the editor's context.
  if (reset === true && !('tokens' in input)) {
    delete stored.tokenOverrides[id];
    return;
  }
  if (reset !== undefined) return refuse('Reset the theme or provide token changes in one request.');
  const patch = asRecord(tokens);
  if (!patch) return refuse('Provide an object of CSS token changes.');
  writeLayer(stored, id, mode, patch, options);
}
