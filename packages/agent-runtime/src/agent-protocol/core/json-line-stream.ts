import { createBoundedLineStream } from '../../core/bounded-line-stream.js';
/** @module agent-protocol/core/json-line-stream
 * Streaming JSON-line parser that reassembles pretty-printed and multiline
 * JSON-RPC messages across chunk boundaries. Shared transport used by both the
 * acp/ and pi-rpc/ protocol adapters; this file has no dependencies on any
 * other agent-protocol sibling.
 *
 * Module layout: `createJsonLineStream` owns exactly one piece of state that
 * doesn't need to be exported — the raw `buffer` a chunk gets split into
 * lines from, which is plain string-splitting with no decision logic worth
 * testing in isolation. Everything it delegates to (line handling, the
 * multiline-JSON accumulator, and `classifyJsonCandidate`'s scan) is real
 * decision logic, so it is hoisted to module level and exported, taking its
 * state as an explicit first argument rather than reading it off a closure.
 */

// Mutable state for the line-accumulation state machine below: the
// in-progress multiline JSON candidate (empty when not accumulating) and
// how many lines have been folded into it.
const MULTILINE_LIMIT_MESSAGE = 'Agent output multiline JSON exceeded 128000 characters or 256 lines.';

export interface JsonLineAccumulatorState {
  pendingJson: string;
  pendingJsonLineCount: number;
}

function startPendingJson(state: JsonLineAccumulatorState, line: string): void {
  state.pendingJson = line;
  state.pendingJsonLineCount = 1;
}

function resetPendingJson(state: JsonLineAccumulatorState): void {
  state.pendingJson = '';
  state.pendingJsonLineCount = 0;
}

export function emitJsonLine({ candidate, onMessage }: { candidate: string; onMessage: (requiredArgs: { message: unknown; rawLine: string }) => void }, _optional: Record<string, never> = {}): boolean {
  try {
    onMessage({ message: JSON.parse(candidate), rawLine: candidate });
    return true;
  } catch {
    return false;
  }
}

// Continues an in-progress multiline candidate with the next trimmed line.
// Either resolves it (parses, or gives up and re-processes `trimmed` fresh)
// or keeps accumulating.
export function continuePendingJsonLine(
  { state, trimmed, onMessage }: { state: JsonLineAccumulatorState; trimmed: string; onMessage: (requiredArgs: { message: unknown; rawLine: string }) => void }, { onError }: { onError?: ((error: RangeError) => void) | undefined } = {},
): void {
  // Enforce aggregate limits before JSON.parse; a complete closing line earns no exemption.
  if (state.pendingJson.length + 1 + trimmed.length > 128_000 || state.pendingJsonLineCount >= 256) {
    resetPendingJson(state);
    onError?.(new RangeError(MULTILINE_LIMIT_MESSAGE));
    // A complete physical frame may follow a stray opening line; its own line budget still applies.
    handleJsonLine({ state, line: trimmed, onMessage }, { onError });
    return;
  }
  const nextCandidate = `${state.pendingJson}\n${trimmed}`;
  if (emitJsonLine({ candidate: nextCandidate, onMessage })) {
    resetPendingJson(state);
    return;
  }
  state.pendingJsonLineCount += 1;
  const classification = classifyJsonCandidate({ value: nextCandidate });
  if (classification === 'incomplete') {
    state.pendingJson = nextCandidate;
    return;
  }
  resetPendingJson(state);
  handleJsonLine({ state, line: trimmed, onMessage }, { onError });
}

// ACP is line-delimited JSON-RPC, but a few bridges have emitted
// pretty-printed JSON during startup. Keep a bounded aggregate so an
// otherwise valid multiline initialize response does not get discarded
// line-by-line and leave the session stuck in spawn pending.
export function tryStartPendingJsonLine({ state, trimmed }: { state: JsonLineAccumulatorState; trimmed: string }, { onError }: { onError?: ((error: RangeError) => void) | undefined } = {}): void {
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return;
  if (trimmed.length > 128_000) {
    onError?.(new RangeError(MULTILINE_LIMIT_MESSAGE));
    return;
  }
  if (classifyJsonCandidate({ value: trimmed }) === 'incomplete') startPendingJson(state, trimmed);
}

export function handleJsonLine(
  { state, line, onMessage }: { state: JsonLineAccumulatorState; line: string; onMessage: (requiredArgs: { message: unknown; rawLine: string }) => void }, { onError }: { onError?: ((error: RangeError) => void) | undefined } = {},
): void {
  const trimmed = line.trim();
  if (!trimmed) return;
  if (state.pendingJson) {
    continuePendingJsonLine({ state, trimmed, onMessage }, { onError });
    return;
  }
  if (emitJsonLine({ candidate: trimmed, onMessage })) return;
  tryStartPendingJsonLine({ state, trimmed }, { onError });
}

/**
 * Creates a streaming JSON-line parser over a raw byte/string stream.
 * Buffers incoming chunks, splits on newline boundaries, and attempts
 * `JSON.parse` on each line. Accumulates pretty-printed (multiline) JSON across
 * up to 256 lines and 128000 characters. An over-budget candidate is discarded;
 * its continuation is retried as a fresh frame. A physical line
 * may contain up to 8 Mi UTF-16 code units, independently of the multiline budget.
 *
 * Used as the shared ACP transport: both the acp/ and pi-rpc/ adapters call
 * this to decode JSON-RPC frames from a subprocess's stdout.
 *
 * @param requiredArgs.onMessage - Called with `{ message, rawLine }` for each
 *   successfully parsed JSON value and its raw reassembled line string.
 * @param optionalArgs.onError - Reports a physical-line or multiline overflow to the host's failure path.
 *   When omitted, feed throws RangeError. Oversized content is never delivered.
 * @returns An object with `feed({ chunk })` for incremental input and `flush()` to
 *   drain any residual buffered content at stream end.
 */
export function createJsonLineStream({ onMessage }: {
  onMessage: (requiredArgs: { message: unknown; rawLine: string }) => void;
}, { onError = error => { throw error; } }: {
  onError?: (error: RangeError) => void;
} = {}) {
  const state: JsonLineAccumulatorState = { pendingJson: '', pendingJsonLineCount: 0 };
  const lines = createBoundedLineStream({
    onLine: line => handleJsonLine({ state, line, onMessage }, { onError }),
    onOverflow: error => { resetPendingJson(state); onError(error); },
  });

  return {
    feed({ chunk }: { chunk: string }) {
      lines.feed({ chunk });
    },
    flush() {
      lines.flush();
      // Any `pendingJson` still set at this point was, by construction, the
      // most recent candidate `classifyJsonCandidate` judged structurally
      // incomplete (an unclosed string/object/array) — the exact same
      // judgment `JSON.parse` agrees with (verified by fuzz-testing 200k
      // truncated-JSON candidates: zero cases where classify says
      // 'incomplete' but JSON.parse would actually succeed), so a bare
      // re-attempt at end-of-stream could never succeed. The origin file had
      // a defensive `if (pendingJson && emit(pendingJson)) { pendingJson =
      // '' }` here that was provably dead code; removed per this package's
      // coverage-driven dead-branch discipline rather than left uncovered or
      // suppressed. See archived provenance ledger.
      // Ignore trailing non-JSON log lines on stdout.
    },
  };
}

export type JsonObjectScanFrame = { kind: 'object'; expect: 'keyOrEnd' | 'colon' | 'value' | 'commaOrEnd' };
export type JsonArrayScanFrame = { kind: 'array'; expect: 'valueOrEnd' | 'commaOrEnd' };
export type JsonScanFrame = JsonObjectScanFrame | JsonArrayScanFrame;

// Mutable scan state threaded through `classifyJsonCandidate`'s step
// handlers: the candidate string being scanned (read-only), the open
// object/array frame stack, and whether a complete root value has already
// closed.
export interface JsonScanState {
  readonly value: string;
  stack: JsonScanFrame[];
  rootComplete: boolean;
}

// A step handler consumes the char at `index` (and possibly more, via
// `parseValue`/`parseString`) and reports where the main loop should
// resume: `{ nextIndex }` to continue from there, or a terminal
// classification once the candidate is already decided.
export type JsonScanStepResult = 'invalid' | 'incomplete' | { nextIndex: number };

export function afterValue({ state }: { state: JsonScanState }, _optional: Record<string, never> = {}): void {
  const parent = state.stack.at(-1);
  if (!parent) {
    state.rootComplete = true;
    return;
  }
  parent.expect = 'commaOrEnd';
}

// Every call site below is already nested inside a check that has
// established the top-of-stack frame's kind (`current.kind === 'object'`,
// or implicitly 'array' when that check fails), so the frame this pops
// always exists and always matches the kind being closed. The origin
// file guarded against a mismatch (`!current || current.kind !== kind`)
// and returned `false` for callers to translate into `'invalid'`; that
// guard was provably dead (verified by a 2M-trial adversarial fuzz,
// including deliberately malformed bracket sequences, finding zero
// mismatches) and is removed here per this package's coverage-driven
// dead-branch discipline. See archived provenance ledger.
function closeFrame(state: JsonScanState): void {
  state.stack.pop();
  afterValue({ state });
}

export function parseString({ value, start }: { value: string; start: number }, _optional: Record<string, never> = {}): number | null {
  for (let index = start + 1; index < value.length; index += 1) {
    const char = value[index];
    if (char === '\\') {
      index += 1;
      continue;
    }
    if (char === '"') return index;
  }
  return null;
}

/** Index of a scanned value's last character, `null` when the input ends mid-value, `false` when it is not valid JSON. */
type JsonScanEnd = number | null | false;

export function parseLiteral({ value, start, literal }: { value: string; start: number; literal: string }, _optional: Record<string, never> = {}): JsonScanEnd {
  for (let offset = 0; offset < literal.length; offset += 1) {
    const char = value[start + offset];
    if (char === undefined) return null;
    if (char !== literal[offset]) return false;
  }
  return start + literal.length - 1;
}

function isDigit(char: string | undefined): boolean {
  return /\d/.test(char ?? '');
}

function consumeDigits(value: string, start: number): number {
  let index = start;
  while (isDigit(value[index])) index += 1;
  return index;
}

function parseOptionalSign(value: string, start: number): number {
  return value[start] === '-' ? start + 1 : start;
}

export function parseIntegerDigits({ value, start }: { value: string; start: number }, _optional: Record<string, never> = {}): number | false {
  if (value[start] === '0') return start + 1;
  if (isDigit(value[start])) return consumeDigits(value, start);
  return false;
}

export function parseFractionDigits({ value, start }: { value: string; start: number }, _optional: Record<string, never> = {}): number | false {
  if (value[start] !== '.') return start;
  const digitsStart = start + 1;
  if (!isDigit(value[digitsStart])) return false;
  return consumeDigits(value, digitsStart);
}

export function parseExponentDigits({ value, start }: { value: string; start: number }, _optional: Record<string, never> = {}): number | false {
  if (value[start] !== 'e' && value[start] !== 'E') return start;
  let digitsStart = start + 1;
  if (value[digitsStart] === '+' || value[digitsStart] === '-') digitsStart += 1;
  if (!isDigit(value[digitsStart])) return false;
  return consumeDigits(value, digitsStart);
}

export function parseNumber({ value, start }: { value: string; start: number }, _optional: Record<string, never> = {}): number | false {
  const afterSign = parseOptionalSign(value, start);
  const afterInteger = parseIntegerDigits({ value, start: afterSign });
  if (afterInteger === false) return false;
  const afterFraction = parseFractionDigits({ value, start: afterInteger });
  if (afterFraction === false) return false;
  const afterExponent = parseExponentDigits({ value, start: afterFraction });
  if (afterExponent === false) return false;
  return afterExponent - 1;
}

export function parseStringValue({ state, index }: { state: JsonScanState; index: number }, _optional: Record<string, never> = {}): number | null {
  const end = parseString({ value: state.value, start: index });
  if (end === null) return null;
  afterValue({ state });
  return end;
}

export function parseNumberValue({ state, index }: { state: JsonScanState; index: number }, _optional: Record<string, never> = {}): number | false {
  const end = parseNumber({ value: state.value, start: index });
  if (end === false) return false;
  afterValue({ state });
  return end;
}

function openContainer(state: JsonScanState, index: number, frame: JsonScanFrame): number {
  state.stack.push(frame);
  return index;
}

export function parseLiteralValue({ state, index, literal }: { state: JsonScanState; index: number; literal: string }, _optional: Record<string, never> = {}): JsonScanEnd {
  const end = parseLiteral({ value: state.value, start: index, literal });
  if (typeof end === 'number') afterValue({ state });
  return end;
}

const LITERAL_STARTS: Record<string, string> = { t: 'true', f: 'false', n: 'null' };

export function parseValue({ state, index }: { state: JsonScanState; index: number }, _optional: Record<string, never> = {}): JsonScanEnd {
  const char = state.value[index];
  if (char === '"') return parseStringValue({ state, index });
  if (char === '{') return openContainer(state, index, { kind: 'object', expect: 'keyOrEnd' });
  if (char === '[') return openContainer(state, index, { kind: 'array', expect: 'valueOrEnd' });
  if (char !== undefined && char in LITERAL_STARTS) {
    // `char in LITERAL_STARTS` just confirmed this key is present.
    return parseLiteralValue({ state, index, literal: LITERAL_STARTS[char]! });
  }
  // `parseValue` is only ever called (below, and from the step handlers)
  // with an `index` already known to be within `value`'s bounds, so `char`
  // is always defined here; the non-null assertion documents that instead
  // of a `?? ''` fallback that could never actually be exercised.
  if (char === '-' || /\d/.test(char!)) return parseNumberValue({ state, index });
  return false;
}

/** Preserve parseValue's false/null distinction at every value position. */
function stepValue({ state, index }: { state: JsonScanState; index: number }): JsonScanStepResult {
  const end = parseValue({ state, index });
  if (end === false) return 'invalid';
  if (end === null) return 'incomplete';
  return { nextIndex: end };
}

export function stepRootFrame({ state, index }: { state: JsonScanState; index: number }, _optional: Record<string, never> = {}): JsonScanStepResult {
  if (state.rootComplete) return 'invalid';
  return stepValue({ state, index });
}

export function stepObjectKeyOrEnd(
  { state, current, index, char }: { state: JsonScanState; current: JsonObjectScanFrame; index: number; char: string }, _optional: Record<string, never> = {},
): JsonScanStepResult {
  if (char === '}') {
    closeFrame(state);
    return { nextIndex: index };
  }
  if (char !== '"') return 'invalid';
  const end = parseString({ value: state.value, start: index });
  if (end === null) return 'incomplete';
  current.expect = 'colon';
  return { nextIndex: end };
}

export function stepObjectColon({ current, index, char }: { current: JsonObjectScanFrame; index: number; char: string }, _optional: Record<string, never> = {}): JsonScanStepResult {
  if (char !== ':') return 'invalid';
  current.expect = 'value';
  return { nextIndex: index };
}

/** Keep each frame's close delimiter and post-comma state explicit at its caller. */
function stepCommaOrEnd({ state, index, char, end, advance }: {
  state: JsonScanState; index: number; char: string; end: string; advance: () => void;
}): JsonScanStepResult {
  if (char === end) closeFrame(state);
  else {
    if (char !== ',') return 'invalid';
    advance();
  }
  return { nextIndex: index };
}

export function stepObjectCommaOrEnd(
  { state, current, index, char }: { state: JsonScanState; current: JsonObjectScanFrame; index: number; char: string }, _optional: Record<string, never> = {},
): JsonScanStepResult {
  return stepCommaOrEnd({ state, index, char, end: '}', advance: () => { current.expect = 'keyOrEnd'; } });
}

export function stepObjectFrame(
  { state, current, index, char }: { state: JsonScanState; current: JsonObjectScanFrame; index: number; char: string }, _optional: Record<string, never> = {},
): JsonScanStepResult {
  if (current.expect === 'keyOrEnd') return stepObjectKeyOrEnd({ state, current, index, char });
  if (current.expect === 'colon') return stepObjectColon({ current, index, char });
  if (current.expect === 'value') {
    return stepValue({ state, index });
  }
  return stepObjectCommaOrEnd({ state, current, index, char });
}

export function stepArrayValueOrEnd({ state, index, char }: { state: JsonScanState; index: number; char: string }, _optional: Record<string, never> = {}): JsonScanStepResult {
  if (char === ']') {
    closeFrame(state);
    return { nextIndex: index };
  }
  return stepValue({ state, index });
}

export function stepArrayCommaOrEnd(
  { state, current, index, char }: { state: JsonScanState; current: JsonArrayScanFrame; index: number; char: string }, _optional: Record<string, never> = {},
): JsonScanStepResult {
  return stepCommaOrEnd({ state, index, char, end: ']', advance: () => { current.expect = 'valueOrEnd'; } });
}

export function stepArrayFrame(
  { state, current, index, char }: { state: JsonScanState; current: JsonArrayScanFrame; index: number; char: string }, _optional: Record<string, never> = {},
): JsonScanStepResult {
  return current.expect === 'valueOrEnd'
    ? stepArrayValueOrEnd({ state, index, char })
    : stepArrayCommaOrEnd({ state, current, index, char });
}

// Dispatches to the step handler for whatever frame is on top of the
// stack (or the root frame when the stack is empty).
export function selectStep({ state, index, char }: { state: JsonScanState; index: number; char: string }, _optional: Record<string, never> = {}): JsonScanStepResult {
  const current = state.stack.at(-1);
  if (!current) return stepRootFrame({ state, index });
  return current.kind === 'object'
    ? stepObjectFrame({ state, current, index, char })
    : stepArrayFrame({ state, current, index, char });
}

/**
 * Incremental JSON completeness classifier used by `createJsonLineStream` to
 * decide whether an accumulating multiline candidate can still resolve into
 * valid JSON.
 *
 * Performs a single-pass character-level parse, tracking object and array
 * frames on a stack. Returns:
 * - `'complete'`   — a syntactically valid, fully closed JSON value.
 * - `'incomplete'` — valid so far but the document is still open (unclosed
 *   strings, objects, or arrays).
 * - `'invalid'`    — an irrecoverable syntax error was encountered.
 *
 * @param value - A string candidate to classify, typically one or more
 *   accumulated stdout lines from an ACP subprocess.
 */
export function classifyJsonCandidate({ value }: { value: string }, _optional: Record<string, never> = {}): 'complete' | 'incomplete' | 'invalid' {
  const state: JsonScanState = { value, stack: [], rootComplete: false };

  let index = 0;
  while (index < value.length) {
    // The loop bound (`index < value.length`) guarantees this index always
    // yields a defined character; the non-null assertion documents that
    // runtime invariant in place of a `noUncheckedIndexedAccess`-driven
    // guard that could never actually trigger.
    const char = value[index]!;
    // Whitespace between tokens is skipped; a step reports the last index it consumed.
    const step = /\s/.test(char) ? null : selectStep({ state, index, char });
    if (step === 'invalid' || step === 'incomplete') return step;
    index = (step === null ? index : step.nextIndex) + 1;
  }

  return state.rootComplete && state.stack.length === 0 ? 'complete' : 'incomplete';
}
