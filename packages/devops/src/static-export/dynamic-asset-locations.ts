import type { HtmlUrlLocation } from './html-url-locations.js';

/** Per HTML document. A UTF-16 code unit needs at most three UTF-8 bytes, so this
 * character budget also keeps scanned inline source below one MiB of UTF-8. */
export interface DynamicAssetBudget { characters: number; references: number }
export function dynamicAssetBudget(_required: Record<string, never>, _optional = {}): DynamicAssetBudget {
  return { characters: 262144, references: 256 };
}

/** Whole root-relative paths only: markup, JSON blobs and executable expressions are not URLs.
 * Prefix admission and path containment are still enforced by the existing crawl/write boundary. */
export function takeDynamicUrl({ value, budget }: { value: string; budget: DynamicAssetBudget }, _optional = {}): boolean {
  if (budget.references === 0 || value.length > 2048) return false;
  if (!/^\/(?!\/)[^\s\\'"<>`\x00-\x1f\x7f]*$/.test(value)) return false;
  budget.references--;
  return true;
}

/** Tokenize comments and whole quoted strings, never execute JavaScript. Consuming whole
 * strings keeps HTML examples inside a JS string from becoming references. Templates are
 * deliberately opaque: interpolation may produce a completely different runtime URL. */
export function scriptAssetLocations({ script, start, budget }: { script: string; start: number; budget: DynamicAssetBudget }, _optional = {}): HtmlUrlLocation[] {
  const source = script.slice(0, budget.characters);
  budget.characters -= source.length;
  const tokens = /\/\/[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)|`(?:\\[\s\S]|[^`\\])*`|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'/g;
  const locations: HtmlUrlLocation[] = [];
  for (const token of source.matchAll(tokens)) {
    if (budget.references === 0) break;
    const text = token[0];
    if (text[0] !== '"' && text[0] !== "'") continue;
    if (!takeDynamicUrl({ value: text.slice(1, -1), budget })) continue;
    locations.push({ start: start + token.index! + 1, end: start + token.index! + text.length - 1, kind: 'url' });
  }
  return locations;
}
