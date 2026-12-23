/**
 * Releases text as it arrives while masking vendor-shaped keys however they are split. Every vendor
 * token sits inside one run of key characters and starts with a literal prefix, so only the run from
 * a prefix (or a part of one at the end) has to wait for the character that ends it.
 */
import { KEY_CHAR, KEY_HEADER_NAMES, KEY_SEPARATOR, keyUnit } from './private-key-shape.js';
import { ALL_VENDOR_KEY_RULES, PRIVATE_KEY_RULE, redactVendorKeys } from './redaction-vendor-keys.js';
import type { StreamingRedactor } from './redaction-stream.js';

const OVERSIZE_MARKER = '[REDACTED:credential]';
const RUN_END = /[^A-Za-z0-9_.+/=-]/;
const BEGIN = PRIVATE_KEY_RULE.prefixes[0]!;
const HEADER = /-----BEGIN ([A-Z ]*)PRIVATE KEY-----/g;
const PARTIAL_HEADER = /^-----BEGIN [A-Z ]*-{0,4}$/;
const TOKEN_PREFIXES = [...new Set(ALL_VENDOR_KEY_RULES.filter(entry => entry !== PRIVATE_KEY_RULE).flatMap(entry => entry.prefixes))];
const TOKEN_START = new RegExp(TOKEN_PREFIXES.map(prefix => prefix.replace('.', '\\.')).join('|'));

const SEPARATORS = new RegExp(KEY_SEPARATOR, 'y');
// While streaming, a line is only closed by a character that has arrived.
const OPEN_UNIT = new RegExp(keyUnit({ end: false }), 'y');
const LAST_UNIT = new RegExp(keyUnit({ end: true }), 'y');
const LEADING_KEY_CHARS = new RegExp(String.raw`^${KEY_CHAR}*(?:\.\.\.|…)?`);
const PARTIAL_ELLIPSIS = /^\.{1,2}$/;
/** A run that is key text whatever follows it. */
const SURE_RUN = new RegExp(`^(?:(?:MI|MH|MC|b3Bl)${KEY_CHAR}*|${KEY_CHAR}{16,})$`);
/** Endings that the next characters could still turn into key content. */
const UNDECIDED = new RegExp(String.raw`^(?:${KEY_CHAR}*[ \t]*(?:\.?|-{0,4}|\\)|\\+|<[^<>\r\n]{0,80}|-{1,5}|-----(?:E(?:N(?:D(?: [A-Z ]*-{0,4})?)?)?)?)$`);

/** A private key header at `at`; `footer` is set once the header is complete. */
interface Header { at: number; length: number; footer?: string }

/** A header whose body is being read. `masked` once the marker has stood in for it. */
interface Key { header: string; footer: string; masked: boolean; midRun: boolean }

interface State {
  held: string;
  /** The last released character, which the vendor lookbehinds read. */
  left: string;
  /** `long` drops the rest of an oversized run. */
  mode: 'text' | 'long';
  /** Set while reading what follows a private key header. */
  key: Key | undefined;
  readonly limit: number;
}

/** Where the text ends in an unfinished copy of one of `prefixes`, else its length. */
function partialTail(text: string, prefixes: readonly string[]): number {
  const longest = Math.max(...prefixes.map(prefix => prefix.length));
  for (let at = Math.max(0, text.length - longest + 1); at < text.length; at += 1) {
    if (prefixes.some(prefix => prefix.startsWith(text.slice(at)))) return at;
  }
  return text.length;
}

function findHeader(text: string, final: boolean): Header | undefined {
  HEADER.lastIndex = 0;
  const full = HEADER.exec(text);
  if (full) return { at: full.index, length: full[0].length, footer: `-----END ${full[1]}PRIVATE KEY-----` };
  // At the end of the stream an unfinished header is ordinary text.
  if (final) return undefined;
  const begun = text.lastIndexOf(BEGIN);
  const at = begun >= 0 && PARTIAL_HEADER.test(text.slice(begun)) ? begun : partialTail(text, [BEGIN]);
  return at < text.length ? { at, length: text.length - at } : undefined;
}

function findToken(text: string): number {
  return Math.min(TOKEN_START.exec(text)?.index ?? text.length, partialTail(text, TOKEN_PREFIXES));
}

function take(state: State, end: number): string {
  const taken = state.held.slice(0, end);
  state.held = state.held.slice(end);
  if (taken) state.left = taken.slice(-1);
  return taken;
}

/** Marks the key once and drops `length` characters of it. */
function mask(state: State, key: Key, length: number): string {
  const marker = key.masked ? '' : PRIVATE_KEY_RULE.replacement;
  key.masked = true;
  take(state, length);
  state.left = ']';
  return marker;
}

/** What follows is not key content: a header that was only mentioned is released as written. */
function endKey(state: State, key: Key): string {
  state.key = undefined;
  if (key.masked) return '';
  state.left = '-';
  return key.header;
}

function matchAt(pattern: RegExp, text: string, at: number): number {
  pattern.lastIndex = at;
  return pattern.exec(text)?.[0].length ?? 0;
}

function headerLineStarting(text: string): boolean {
  const name = /^[A-Za-z-]+/.exec(text)?.[0];
  if (!name) return false;
  if (name.length === text.length) return KEY_HEADER_NAMES.some(known => known.startsWith(name));
  return KEY_HEADER_NAMES.includes(name) && /^[ \t]*(?::[^\r\n\\"']*)?$/.test(text.slice(name.length));
}

/** Drop the rest of a long key line; false while more of it may follow. */
function skipRun(state: State, key: Key): boolean {
  take(state, LEADING_KEY_CHARS.exec(state.held)![0].length);
  key.midRun = state.held === '' || state.held === '\\' || PARTIAL_ELLIPSIS.test(state.held);
  return !key.midRun;
}

/** No complete key line at `at`: wait, take an unfinished one, or leave the key. */
function stepOpenLine(state: State, key: Key, at: number, final: boolean): string | undefined {
  const rest = state.held.slice(at);
  if (SURE_RUN.test(rest)) {
    key.midRun = true;
    return mask(state, key, state.held.length);
  }
  const waiting = !final && state.held.length < state.limit && (UNDECIDED.test(rest) || headerLineStarting(rest));
  if (waiting) return undefined;
  const last = final ? matchAt(LAST_UNIT, state.held, at) : 0;
  return last > 0 ? mask(state, key, at + last) : endKey(state, key);
}

/** A numbered line starts after a real newline and uses a tab between its number and text. */
function numberedLineContent(state: State, at: number, final: boolean): number | undefined {
  if (!/\n[ \t]*$/.test(state.held.slice(0, at))) return at;
  const rest = state.held.slice(at);
  const prefix = /^\d{1,20}\t/.exec(rest);
  if (prefix) {
    const afterNumber = at + prefix[0].length;
    return afterNumber + matchAt(SEPARATORS, state.held, afterNumber);
  }
  // A split number may still turn into a prefix, but it may only wait within the hold limit.
  if (!final && state.held.length < state.limit && /^\d{1,20}$/.test(rest)) return undefined;
  return at;
}

function stepKey(state: State, key: Key, final: boolean): string | undefined {
  if (key.midRun && !skipRun(state, key)) return final ? endKey(state, key) : undefined;
  const at = numberedLineContent(state, matchAt(SEPARATORS, state.held, 0), final);
  if (at === undefined) return undefined;
  if (state.held.startsWith(key.footer, at)) {
    const marker = mask(state, key, at + key.footer.length);
    state.key = undefined;
    return marker;
  }
  const unit = matchAt(OPEN_UNIT, state.held, at);
  if (unit === 0) return stepOpenLine(state, key, at, final);
  if (!final && PARTIAL_ELLIPSIS.test(state.held.slice(at + unit))) return undefined;
  return mask(state, key, at + unit);
}

/** Where the leading run stops: its first non-key character, else the header or the end of the text. */
function runEnd(text: string, header: Header | undefined): { end: number; ended: boolean } {
  const cut = header?.at ?? text.length;
  const found = text.search(RUN_END);
  const ended = found >= 0 && found < cut;
  return { end: ended ? found : cut, ended };
}

function stepLong(state: State, header: Header | undefined): string | undefined {
  const { end, ended } = runEnd(state.held, header);
  take(state, end);
  if (ended || header?.footer !== undefined) {
    state.mode = 'text';
    return '';
  }
  // A header that never completes is not a key; stop holding it.
  if (header && state.held.length >= state.limit) return take(state, state.held.length);
  return end > 0 ? '' : undefined;
}

/** The header starts the held text. */
function stepHeader(state: State, header: Header): string | undefined {
  if (header.footer !== undefined) {
    state.key = { header: state.held.slice(0, header.length), footer: header.footer, masked: false, midRun: false };
    state.held = state.held.slice(header.length);
    return '';
  }
  return state.held.length < state.limit ? undefined : take(state, state.held.length);
}

/** A key may start the held text; it is decided once its run of key characters ends. */
function stepRun(state: State, header: Header | undefined, final: boolean): string | undefined {
  const { end, ended } = runEnd(state.held, header);
  if (end >= state.limit) {
    state.mode = 'long';
    return OVERSIZE_MARKER;
  }
  // An unfinished header must not let the run before it, or itself, grow without bound.
  const decided = ended || header?.footer !== undefined || (header === undefined && final)
    || state.held.length - end >= state.limit;
  if (!decided) return undefined;
  const context = state.left;
  return redactVendorKeys({ text: context + take(state, end) }).slice(context.length);
}

function step(state: State, final: boolean): string | undefined {
  if (state.key) return stepKey(state, state.key, final);
  const header = findHeader(state.held, final);
  if (state.mode === 'long') return stepLong(state, header);
  if (state.held === '') return undefined;
  const cut = header?.at ?? state.held.length;
  const safe = Math.min(findToken(state.held), cut);
  if (safe > 0) return take(state, safe);
  return header && cut === 0 ? stepHeader(state, header) : stepRun(state, header, final);
}

function drain(state: State, final: boolean): string {
  let output = '';
  for (let next = step(state, final); next !== undefined; next = step(state, final)) output += next;
  return output;
}

export function createVendorKeyStream(limit: number): StreamingRedactor {
  const state: State = { held: '', left: '', mode: 'text', key: undefined, limit };
  return {
    push(delta) {
      state.held += delta;
      return drain(state, false);
    },
    flush() {
      const output = drain(state, true);
      state.held = '';
      return output;
    },
  };
}

/** Exact secrets are masked first; the vendor stage only sees text the exact stage has resolved. */
export function chainRedactors(first: StreamingRedactor, second: StreamingRedactor): StreamingRedactor {
  return {
    push: delta => second.push(first.push(delta)),
    flush: () => second.push(first.flush()) + second.flush(),
  };
}
