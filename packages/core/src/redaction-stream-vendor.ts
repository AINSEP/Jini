/**
 * Releases text as it arrives while masking vendor-shaped keys however they are split. Every vendor
 * token sits inside one run of key characters and starts with a literal prefix, so only the run from
 * a prefix (or a part of one at the end) has to wait for the character that ends it.
 */
import { ALL_VENDOR_KEY_RULES, PRIVATE_KEY_RULE, redactVendorKeys } from './redaction-vendor-keys.js';
import type { StreamingRedactor } from './redaction-stream.js';

const OVERSIZE_MARKER = '[REDACTED:credential]';
const RUN_END = /[^A-Za-z0-9_.+/=-]/;
const BEGIN = PRIVATE_KEY_RULE.prefixes[0]!;
const HEADER = /-----BEGIN ([A-Z ]*)PRIVATE KEY-----/g;
const PARTIAL_HEADER = /^-----BEGIN [A-Z ]*-{0,4}$/;
const TOKEN_PREFIXES = [...new Set(ALL_VENDOR_KEY_RULES.filter(entry => entry !== PRIVATE_KEY_RULE).flatMap(entry => entry.prefixes))];
const TOKEN_START = new RegExp(TOKEN_PREFIXES.map(prefix => prefix.replace('.', '\\.')).join('|'));

/** A private key header at `at`; `footer` is set once the header is complete. */
interface Header { at: number; length: number; footer?: string }

interface State {
  held: string;
  /** The last released character, which the vendor lookbehinds read. */
  left: string;
  /** `long` drops the rest of an oversized run; `block` drops a private key body. */
  mode: 'text' | 'long' | 'block';
  footer: string | undefined;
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

function openBlock(state: State, footer: string | undefined, length: number): void {
  state.mode = 'block';
  state.footer = footer;
  take(state, length);
}

/** Each step returns its output, or undefined when it needs more input. */
function stepBlock(state: State): string | undefined {
  const at = state.footer === undefined ? -1 : state.held.indexOf(state.footer);
  if (at < 0) {
    // Keep only what could be the start of the footer.
    state.held = state.footer === undefined ? '' : state.held.slice(1 - state.footer.length);
    return undefined;
  }
  take(state, at + state.footer!.length);
  state.mode = 'text';
  state.left = ']';
  return '';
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
  if (header && state.held.length >= state.limit) openBlock(state, undefined, state.held.length);
  return end > 0 ? '' : undefined;
}

/** The header starts the held text. */
function stepHeader(state: State, header: Header): string | undefined {
  if (header.footer !== undefined) {
    openBlock(state, header.footer, header.length);
    return PRIVATE_KEY_RULE.replacement;
  }
  if (state.held.length < state.limit) return undefined;
  openBlock(state, undefined, state.held.length);
  return OVERSIZE_MARKER;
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
  if (state.mode === 'block') return stepBlock(state);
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
  const state: State = { held: '', left: '', mode: 'text', footer: undefined, limit };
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
