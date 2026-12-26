// The strings held inside brackets after a label: lists, nested lists, objects and flat header pairs.
import { CATEGORY, COOKIE_PAIR_RE } from './redaction-patterns.js';
import type { SpanPass } from './redaction-spans.js';

/** Where a label value ends. `open` is the length of its opening quote (0 when unquoted, 2 for an
 * escaped `\"` or `\'`); `closingQuote` is where the matching one starts, or -1. */
export interface LabelValue {
  end: number;
  closingQuote: number;
  open: number;
}

// A quoted string that a colon follows is an object's key (`{"type": ...}`), not a wrapped value.
const KEY_COLON_RE = /\s{0,8}:/y;
// An item that is no string (`null`, `1`, a variable). It stops at `:` and `=`, so a walk that
// wanders into prose or code ends at the next assignment.
const SCALAR_RE = /[^\s,:;=()[\]{}"'\\]{1,64}/y;
// A schema describes the secret and holds none.
const SCHEMA_RE = /\{[^{}]{0,256}?(?<![\w$])type\\?["']?\s{0,8}:\s{0,8}\\?["'](?:string|number|integer|boolean|object|array|null)\\?["']/y;
const LINE_BREAK_RE = /[\r\n]/g;
// A quoted string from its opening quote to before the closing one. None can fail after the quote.
// Runs of ordinary characters are consumed together, so a huge string keeps no state per character.
const STRING_BODIES: ReadonlyMap<string, RegExp> = new Map([
  ['"', /"[^"\\\r\n]*(?:\\[^\r\n][^"\\\r\n]*)*/y], ["'", /'[^'\\\r\n]*(?:\\[^\r\n][^'\\\r\n]*)*/y],
  ['\\"', /\\"[^\\\r\n]*(?:(?:\\\\(?:\\["'])?|\\(?![\\"])[^\r\n])[^\\\r\n]*)*/y],
  ["\\'", /\\'[^\\\r\n]*(?:(?:\\\\(?:\\["'])?|\\(?![\\'])[^\r\n])[^\\\r\n]*)*/y],
]);

/** True when the string opening at `start` is followed by a colon. */
export function isObjectKey(text: string, start: number): boolean {
  return colonEnd(text, quotedStringAt(text, start).end) !== undefined;
}

/** The quoted string opening at `start`; one that never closes runs to the end of its line. */
export function quotedStringAt(text: string, start: number): LabelValue {
  const opener = /\\*["']/y;
  opener.lastIndex = start;
  const quote = opener.exec(text)?.[0] ?? text.charAt(start);
  if (quote.length > 2) return deepQuotedStringAt(text, start, quote);
  const open = quote.length;
  const body = new RegExp(STRING_BODIES.get(quote)!);
  body.lastIndex = start;
  body.test(text);
  const stop = body.lastIndex;
  if (text.startsWith(quote, stop)) return { end: stop + open, closingQuote: stop, open };
  const lineBreak = new RegExp(LINE_BREAK_RE);
  lineBreak.lastIndex = stop;
  return { end: lineBreak.exec(text)?.index ?? text.length, closingQuote: -1, open };
}

/** Escaped quotes of a different depth belong to the value. Scan complete runs so their
 * suffixes cannot masquerade as the closing delimiter. */
function deepQuotedStringAt(text: string, start: number, quote: string): LabelValue {
  const open = quote.length;
  const delimiter = /\\+["']?|[\r\n]/g;
  delimiter.lastIndex = start + open;
  for (let match = delimiter.exec(text); match; match = delimiter.exec(text)) {
    if (match[0] === quote) return { end: delimiter.lastIndex, closingQuote: match.index, open };
    if (/^[\r\n]/.test(match[0])) return { end: match.index, closingQuote: -1, open };
  }
  return { end: text.length, closingQuote: -1, open };
}

/** A place in a walk: `braces` counts the objects entered and `afterItem` waits for a separator. */
interface Walk {
  at: number;
  depth: number;
  braces: number;
  afterItem: boolean;
  /** The end of the last string seen before any object was entered. */
  flatEnd: number;
  entered: boolean;
}

interface WalkOptions {
  text: string;
  /** Called for every string that is a value, not a key. */
  onString: (start: number, value: LabelValue) => void;
  /** Whether objects are read too. Only a label that names a secret by itself reads them. */
  objects: boolean;
}

/** Masks the strings listed after a wrapped one and returns where the last ends.
 * Each starts past the one before, so a list is read once.
 *
 * Visits every string of the bracketed value around `at`, `depth` brackets deep. Returns where the
 * walk stopped, and the end of the last string of the list itself: the label scan resumes there, so
 * that an object's own labels are still read.
 * @complexity O(chars walked): every step moves forward. */
export function walkContainer(options: WalkOptions, { at, depth, afterItem }: {
  at: number; depth: number; afterItem: boolean;
}): { stop: number; flatEnd: number } {
  const walk: Walk = { at, depth, braces: 0, afterItem, flatEnd: at, entered: false };
  let going = true;
  while (going) going = walkStep(options, walk);
  return { stop: walk.at, flatEnd: walk.flatEnd };
}

/** Reads one separator, bracket or item; false ends the walk. */
function walkStep(options: WalkOptions, walk: Walk): boolean {
  const gap = /\s{0,64}/y;
  gap.lastIndex = walk.at;
  gap.test(options.text);
  walk.at = gap.lastIndex;
  const char = options.text.charAt(walk.at);
  // The comma between two strings of a wrapped list.
  if (char === ',') return stepSeparator(walk);
  if (char === ']' || char === ')' || char === '}') return stepClose(char, walk);
  if (walk.afterItem) return false;
  if (char === '[' || char === '(' || char === '{') return stepOpen(options, char, walk);
  return stepItem(options, walk);
}

function stepSeparator(walk: Walk): boolean {
  if (!walk.afterItem) return false;
  walk.afterItem = false;
  walk.at += 1;
  return true;
}

function stepClose(char: string, walk: Walk): boolean {
  if (char === '}' && walk.braces > 0) walk.braces -= 1;
  walk.depth -= 1;
  walk.afterItem = true;
  walk.at += 1;
  return walk.depth > 0;
}

function stepOpen({ text, objects }: WalkOptions, char: string, walk: Walk): boolean {
  if (char === '{') {
    const schema = new RegExp(SCHEMA_RE);
    schema.lastIndex = walk.at;
    if (!objects || schema.test(text)) return false;
    walk.braces += 1;
    walk.entered = true;
  }
  walk.depth += 1;
  walk.at += 1;
  return true;
}

function stepItem({ text, onString }: WalkOptions, walk: Walk): boolean {
  const opener = /\\*["']/y;
  opener.lastIndex = walk.at;
  const quoted = opener.test(text);
  const value = quoted ? quotedStringAt(text, walk.at) : undefined;
  const end = value ? value.end : scalarEnd(text, walk.at);
  if (end === undefined) return false;
  const colon = colonEnd(text, end);
  if (colon !== undefined) {
    // Only an object has keys.
    walk.at = colon;
    return walk.braces > 0;
  }
  if (value) {
    onString(walk.at, value);
    if (!walk.entered) walk.flatEnd = end;
  }
  walk.at = end;
  walk.afterItem = true;
  return true;
}

function scalarEnd(text: string, at: number): number | undefined {
  const scalar = new RegExp(SCALAR_RE);
  scalar.lastIndex = at;
  return scalar.test(text) ? scalar.lastIndex : undefined;
}

function colonEnd(text: string, at: number): number | undefined {
  const colon = new RegExp(KEY_COLON_RE);
  colon.lastIndex = at;
  return colon.test(text) ? colon.lastIndex : undefined;
}

/** A cookie listed flat, its header name and then its value, as raw header lists hold it. */
export function collectCookiePairs({ text, add }: SpanPass, _options = {}): void {
  const regex = new RegExp(COOKIE_PAIR_RE.source, COOKIE_PAIR_RE.flags);
  for (let match = regex.exec(text); match; match = regex.exec(text)) {
    const start = regex.lastIndex;
    const value = quotedStringAt(text, start);
    add(start + value.open, value.closingQuote === -1 ? value.end : value.closingQuote, CATEGORY.labeledSecret);
    regex.lastIndex = value.end;
  }
}
