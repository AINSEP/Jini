/**
 * @file A small CSS rule splitter: just enough tokenizing to find each rule's prelude and block.
 *
 * It honours comments, quoted strings and parentheses (so `url(data:…;…)`, `:is(…)` and quoted
 * braces never end a rule) and leaves block text untouched. It does not validate declarations; the
 * browser still does that. Unbalanced input is refused, because it cannot be wrapped safely.
 */
/** A stylesheet the scoper cannot wrap. The message completes "the stylesheet was refused because …". */
export class CssRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CssRefusal';
  }
}

/** A rule ending in `;` has no block. */
export interface CssRule {
  readonly prelude: string;
  readonly block?: string;
}

/** Index just past a comment or quoted string that starts at `at`, or -1 when none starts there. */
function skipOpaque(css: string, at: number): number {
  const char = css[at];
  if (char === '/' && css[at + 1] === '*') {
    const end = css.indexOf('*/', at + 2);
    if (end < 0) throw new CssRefusal('it has an unterminated comment');
    return end + 2;
  }
  if (char !== '"' && char !== "'") return -1;
  return afterQuotedString(css, at, char);
}

function afterQuotedString(css: string, at: number, char: string): number {
  for (let index = at + 1; index < css.length; index++) {
    if (css[index] === '\\') index++;
    else if (css[index] === char) return index + 1;
    else if (css[index] === '\n') break;
  }
  throw new CssRefusal('it has an unterminated string');
}

/** First of `stops` outside comments, strings and parentheses, or -1. */
function findTopLevel(css: string, from: number, stops: string): number {
  let parens = 0;
  for (let index = from; index < css.length; index++) {
    const skipped = skipOpaque(css, index);
    if (skipped >= 0) {
      index = skipped - 1;
      continue;
    }
    const char = css[index]!;
    if (char === '(') parens++;
    else if (char === ')') parens = Math.max(0, parens - 1);
    else if (parens === 0 && stops.includes(char)) return index;
  }
  return -1;
}

/** Index of the `}` matching the `{` at `open`. */
function blockEnd(css: string, open: number): number {
  let depth = 0;
  for (let index = open; ; index++) {
    index = findTopLevel(css, index, '{}');
    if (index < 0) throw new CssRefusal('it has a block without its closing "}"');
    depth += css[index] === '{' ? 1 : -1;
    if (depth === 0) return index;
  }
}

/** Remove comments outside strings, for classifying preludes such as a commented-out `@import`. */
export function stripCssComments(text: string): string {
  let out = '';
  let index = 0;
  while (index < text.length) {
    const skipped = skipOpaque(text, index);
    if (skipped < 0) out += text[index++];
    else {
      out += text[index] === '/' ? ' ' : text.slice(index, skipped);
      index = skipped;
    }
  }
  return out;
}

function appendStatement(rules: CssRule[], prelude: string): void {
  if (prelude) rules.push({ prelude });
}

/** Split one level of CSS into rules. Call again on a block to read nested rules.
 * @complexity O(n) in css length, plus one extra pass per nesting level. */
export function splitCssRules(css: string): CssRule[] {
  const rules: CssRule[] = [];
  let at = 0;
  for (;;) {
    const stop = findTopLevel(css, at, '{};');
    if (stop < 0) break;
    if (css[stop] === '}') throw new CssRefusal('it has a "}" without its opening "{"');
    const prelude = stripCssComments(css.slice(at, stop)).trim();
    if (css[stop] === ';') {
      appendStatement(rules, prelude);
      at = stop + 1;
      continue;
    }
    const end = blockEnd(css, stop);
    rules.push({ prelude, block: css.slice(stop + 1, end) });
    at = end + 1;
  }
  if (stripCssComments(css.slice(at)).trim()) throw new CssRefusal('it ends with a rule that has no block or closing ";"');
  return rules;
}

/** Split selectors outside functional pseudo-classes, escaped characters and attribute strings. */
export function splitSelectorList(selectors: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let depth = 0;
  for (let at = 0; at < selectors.length; at++) {
    const skipped = skipOpaque(selectors, at);
    if (skipped >= 0) { at = skipped - 1; continue; }
    const char = selectors[at];
    if (char === '\\') at++;
    else if (char === '(') depth++;
    else if (char === ')') depth--;
    else if (char === ',' && depth === 0) {
      parts.push(selectors.slice(start, at));
      start = at + 1;
    }
  }
  parts.push(selectors.slice(start));
  return parts;
}

/** Nested style rules can use sibling combinators to leave the mount in prefix mode. */
export function hasNestedStyle(block: string): boolean {
  return findTopLevel(block, 0, '{') >= 0;
}
