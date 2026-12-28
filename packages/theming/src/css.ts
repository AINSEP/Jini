import type { ThemeToken } from './contract.js';
import { cssSizeError, resolveThemePackageLimits, type ThemePackageLimits } from './package-limits.js';

export { maxThemeCssBytes } from './package-limits.js';

export type ThemeCssOptions = {
  allowedFontImports?: readonly string[]; packageLimits?: Partial<ThemePackageLimits>;
  /** The tokens a theme package is checked and explained against. Defaults to `themeTokens`. */
  tokenContract?: readonly ThemeToken[];
};
export type Validation = { ok: true; tokens: number } | { ok: false; error: string };

const fontImport = /^@import[ \t\r\n\f]+(?:url\([ \t\r\n\f]*(['"]?)(https:\/\/[a-zA-Z0-9_+%:;@&=,./?-]+)\1[ \t\r\n\f]*\)|(['"])(https:\/\/[a-zA-Z0-9_+%:;@&=,./?-]+)\3)[ \t\r\n\f]*;/;
const leadingTrivia = /^(?:[ \t\r\n\f]+|\/\*[\s\S]*?\*\/)*/;
const selectors: ReadonlySet<string> = new Set([':root', ':root[data-color-scheme="light"]', ':root[data-color-scheme="dark"]']);
const unsafeCss = /[<\\\u0000-\u0008\u000e-\u001f]/;
const tokenName = /^--[a-z0-9][a-z0-9-]*$/i;
const tokenError = 'Theme CSS may only set custom properties (--tokens) inside :root, :root[data-color-scheme="light"] or :root[data-color-scheme="dark"] blocks. Do not use reserved --jini- tokens, !important or resource functions.';

export function allowedFontImport(input: string, { allowedFontImports = [] }: ThemeCssOptions = {}): boolean {
  const url = URL.parse(input);
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.hash) return false;
  return allowedFontImports.some(allowed => allowed === url.origin || allowed === url.origin + url.pathname);
}

/** Separate each sheet's optional font imports so composing sheets never strands a late @import. */
export function splitThemeCss(css: string, options: ThemeCssOptions = {}): { imports: string[]; rules: string } {
  const imports: string[] = [];
  let rules = css;
  while (rules) {
    const trivia = leadingTrivia.exec(rules)![0].length;
    const match = fontImport.exec(rules.slice(trivia));
    if (!match || !allowedFontImport((match[2] ?? match[4])!, options)) break;
    const end = trivia + match[0].length;
    imports.push(rules.slice(trivia, end));
    rules = rules.slice(end);
  }
  return { imports, rules: rules.trim() };
}

export function stripCssComments(css: string): string {
  // A quoted comment delimiter cannot hide rules.
  return css.replace(/\/\*[\s\S]*?\*\/|"[^"\r\n\f]*"|'[^'\r\n\f]*'/g, match => match.startsWith('/*') ? ' ' : match);
}

export function normalizeSelector(selector: string): string {
  return selector.trim().replace(/\s+/g, ' ').replace(/'/g, '"');
}

const valueFunctions: ReadonlySet<string> = new Set(['var', 'calc', 'min', 'max', 'clamp', 'rgb', 'rgba', 'hsl', 'hsla', 'hwb', 'lab', 'lch',
  'oklab', 'oklch', 'color', 'color-mix', 'light-dark']);

/** Only the value syntax used by colors, typography, sizes and shadows. No function can load a resource. */
function validThemeValue(value: string): boolean {
  const part = /"[^";{}\r\n\f]*"|'[^';{}\r\n\f]*'|([-a-z_][-a-z0-9_]*)\(|[a-z0-9_#.+%+-]+|[,*/ \t\r\n\f]|([()])/iy;
  let depth = 0;
  while (part.lastIndex < value.length) {
    const match = part.exec(value);
    if (!match) return false;
    depth = nextDepth(match, depth);
    if (depth < 0) return false;
  }
  return depth === 0;
}

function nextDepth(match: RegExpExecArray, depth: number): number {
  const [, name, paren] = match;
  if (name) return valueFunctions.has(name.toLowerCase()) ? depth + 1 : -1;
  if (paren === '(') return depth ? depth + 1 : -1;
  return paren === ')' ? depth - 1 : depth;
}

function validDeclaration(declaration: string): boolean {
  const colon = declaration.indexOf(':');
  if (colon < 0) return false;
  const name = declaration.slice(0, colon).trim();
  const value = declaration.slice(colon + 1).trim();
  return validThemeTokenName(name) && !!value && validThemeValue(value);
}

export function validThemeTokenName(name: string): boolean {
  return tokenName.test(name) && !/^--jini-/i.test(name);
}

export function validThemeToken(name: string, value: string): boolean {
  return validThemeTokenName(name) && !!value.trim() && !unsafeCss.test(value)
    && !value.includes('/*') && themeCssText(value) !== undefined && validThemeValue(value);
}

function countTokens(rules: string): number {
  let rest = stripCssComments(rules).trim();
  if (rest.includes('/*')) return 0;
  let tokens = 0;
  while (rest) {
    const block = /^([^{}]+)\{([^{}]*)\}/.exec(rest);
    if (!block || !selectors.has(normalizeSelector(block[1]!))) return 0;
    const declarations = block[2]!.split(';').filter(item => item.trim());
    if (!declarations.every(validDeclaration)) return 0;
    tokens += declarations.length;
    rest = rest.slice(block[0].length).trim();
  }
  return tokens;
}

export function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

function cssBytes(text: string, maxBytes: number): number {
  return text.length > maxBytes ? text.length : utf8Bytes(text);
}

export function decodeUtf8(bytes: Uint8Array): string | undefined {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return undefined; }
}

export function themeCssText(input: string | Uint8Array): string | undefined {
  // TextEncoder replaces unpaired surrogates, so reject them before validating string input.
  if (typeof input !== 'string') return decodeUtf8(input);
  return /[\uD800-\uDFFF]/u.test(input) ? undefined : input;
}

/** Every rule that could style an element, load an unapproved URL or end a style element is refused. */
export function validateThemeCss(input: string | Uint8Array, options: ThemeCssOptions = {}): Validation {
  const { maxThemeCssBytes } = resolveThemePackageLimits(options.packageLimits);
  const size = typeof input === 'string' ? cssBytes(input, maxThemeCssBytes) : input.byteLength;
  if (size > maxThemeCssBytes) return { ok: false, error: cssSizeError(maxThemeCssBytes) };
  const css = themeCssText(input);
  if (css === undefined) return { ok: false, error: 'Theme CSS must be valid UTF-8.' };
  if (!css.trim()) return { ok: false, error: 'Paste or upload a theme.css first.' };
  if (unsafeCss.test(css)) return { ok: false, error: tokenError };
  const tokens = countTokens(splitThemeCss(css, options).rules);
  return tokens ? { ok: true, tokens } : { ok: false, error: tokenError };
}
