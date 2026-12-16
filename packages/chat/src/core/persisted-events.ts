/**
 * The persisted form of a message's events: what `events_json` stores, as opposed to what a live
 * run streams. Every writer of `events_json` goes through {@link persistedEvents}, so one
 * conversation-sized payload is not stored (and then re-read, re-parsed and re-sent) many times.
 *
 * Measured on a real Codex + Playwright chat (2026-12-15): one assistant turn was 86 MB, of which
 * 49 MB was `raw` events. A runtime line reader with a 64 KiB limit handed each over-long JSONL
 * line to the raw fallback as 65,536-character chunks, mostly mid-base64 screenshot data that the
 * matching `tool_result` already holds. Another 17 MB was `tool_use` input, up to 6 MB for one
 * Playwright call with inline code. Three rules, each leaving a marker with the original size:
 * 1. A chunk run (one or more raw lines of exactly {@link RAW_CHUNK_CHARS} characters, plus the one
 *    raw line directly after them, its tail) is dropped and replaced by one short raw marker line.
 *    Only a raw line directly after a chunk counts as a tail; a short raw line anywhere else is kept.
 * 2. Any other raw line over {@link PERSISTED_RAW_LINE_CHARS} keeps its head plus a marker suffix.
 *    Persisted raw lines are diagnostics: `durable-projection.ts` looks for a short resume error.
 * 3. A `tool_use` (or `bridgeCall`) input whose JSON exceeds {@link PERSISTED_TOOL_INPUT_CHARS} has
 *    its long strings cut, see {@link persistedToolInput}.
 * Tool results, images included, are kept whole: renderers show them and continuation replays them.
 *
 * The projection must be stable for checkpoint deltas (`checkpoint-delta.ts` compares the saved
 * prefix by reference first): an unchanged input event maps to the same output object on every
 * call, and a chunk run's marker depends only on the run itself, so appending events changes no
 * earlier output except a run that is still growing. It is idempotent: projecting persisted
 * events returns them unchanged.
 */
import type { AgentEvent } from '@jini-ai/core/contracts/site/chat-core';
import { sha256Hex } from './sha256.js';

/** The chunk size of the runtime's over-long line fallback: a line of exactly this length was cut. */
export const RAW_CHUNK_CHARS = 65_536;
/** Longest raw line stored whole. A resume diagnostic is a few hundred characters. */
export const PERSISTED_RAW_LINE_CHARS = 4_096;
/** Longest serialized tool input stored whole. */
export const PERSISTED_TOOL_INPUT_CHARS = 65_536;
/** In an over-limit tool input, each string longer than this keeps only this many characters. */
export const PERSISTED_INPUT_STRING_CHARS = 4_096;
/** Start of the raw line that replaces a dropped chunk run. */
export const RAW_CHUNKS_DROPPED_MARKER = '[jini: raw chunk run not persisted;';
/** Start of the suffix that ends every truncated string (raw line or tool-input string). ASCII on
 * purpose: one non-Latin-1 character makes V8 hold the whole events_json as a two-byte string. */
export const TRUNCATED_MARKER = '...[jini: truncated before persisting;';

/** The key that marks a {@link TruncatedToolInput}. Namespaced so a real tool input with a
 * `preview` or `truncated` field is never mistaken for a stand-in. */
export const TRUNCATED_INPUT_KEY = '__jini_truncated__';

/** The stand-in for a tool input still over the limit after its long strings were cut. */
export interface TruncatedToolInput {
  readonly [TRUNCATED_INPUT_KEY]: 1;
  readonly reason: 'tool input over the persisted limit';
  /** A delegated call's `toolId`, kept so the durable tool guard can still tell which tool ran. */
  readonly toolId?: string;
  /** SHA-256 (hex) of the full input's canonical JSON: which input it was, without storing it. */
  readonly inputSha256: string;
  /** Length of the input's canonical JSON (sorted keys), in characters and UTF-8 bytes. */
  readonly originalChars: number;
  readonly originalBytes: number;
  readonly keptChars: number;
  /** The first `keptChars` characters of the canonical JSON; not itself valid JSON. */
  readonly preview: string;
}

/** UTF-8 byte count without allocating an encoded copy of a multi-MB string. */
function utf8Bytes(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    // A surrogate pair is one 4-byte code point. A lone surrogate encodes as U+FFFD, 3 bytes.
    else if (code >= 0xd800 && code <= 0xdbff && (text.charCodeAt(index + 1) & 0xfc00) === 0xdc00) { bytes += 4; index++; }
    else bytes += 3;
  }
  return bytes;
}

/** `text` cut to `keep` characters plus a marker with its original size. A cut string is left alone. */
function cutString(text: string, keep: number): string {
  if (text.length <= keep) return text;
  if (text.startsWith(TRUNCATED_MARKER, keep) && text.endsWith(']')) return text;
  return `${text.slice(0, keep)}${TRUNCATED_MARKER} kept ${keep} of ${text.length} characters (${utf8Bytes(text)} bytes)]`;
}

/** JSON with object keys sorted at every depth: key order must not change a tool input's identity.
 * The durable tool guard's `canonicalToolInput` is this function. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const object = value as Record<string, unknown>;
    return `{${Object.keys(object).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(object[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function cutStrings(value: unknown): unknown {
  if (typeof value === 'string') return cutString(value, PERSISTED_INPUT_STRING_CHARS);
  if (Array.isArray(value)) return value.map(cutStrings);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, cutStrings(item)]));
  }
  return value;
}

/**
 * The identity the durable tool guard compares: canonical JSON after the same string cuts storage
 * applies. Equal for a saved call and a new one whenever their full inputs are equal, whether or
 * not the saved copy was cut.
 */
export function toolInputIdentity(input: unknown): string {
  return canonicalJson(cutStrings(input));
}

function isStandIn(input: unknown): input is TruncatedToolInput {
  return typeof input === 'object' && input !== null && (input as Record<string, unknown>)[TRUNCATED_INPUT_KEY] === 1;
}

function hasCutString(value: unknown): boolean {
  if (typeof value === 'string') return value.includes(TRUNCATED_MARKER);
  if (Array.isArray(value)) return value.some(hasCutString);
  if (value !== null && typeof value === 'object') return Object.values(value).some(hasCutString);
  return false;
}

/**
 * Whether a saved tool input is not the whole input: a stand-in, or any string carrying the cut
 * marker. Such an input cannot prove a new call differs from it, so the durable tool guard must
 * treat it as matching every call to the same tool (fail closed). A real input that happens to
 * contain the marker text is also treated as cut, which only makes the guard stricter.
 * @complexity O(input size).
 */
export function isCutToolInput(input: unknown): boolean {
  return isStandIn(input) || hasCutString(input);
}

/** The `toolId` a stand-in kept, for a delegated call whose wrapper input was replaced. */
export function standInToolId(input: unknown): string | undefined {
  return isStandIn(input) ? input.toolId : undefined;
}

/**
 * A tool input's persisted form. Within the limit it is returned as is. Over it, every string
 * longer than {@link PERSISTED_INPUT_STRING_CHARS} is cut with a marker, which keeps the shape
 * (a delegated call's `toolId`, a command's flags) and the head of a large code or HTML payload.
 * If that is still over the limit, a {@link TruncatedToolInput} stand-in replaces the input.
 *
 * Deterministic and idempotent. A cut input no longer identifies its call, so the durable tool
 * guard (`hasUnknownToolCall`) checks {@link isCutToolInput} and treats such a saved call as
 * matching any new call to the same tool: an unknown outcome is never assumed safe to repeat.
 * The stand-in keeps a delegated call's `toolId` for that check, and a SHA-256 of the full input.
 * @complexity O(input size) time and space.
 */
export function persistedToolInput(input: unknown): unknown {
  if (isStandIn(input)) return input;
  const json = JSON.stringify(input);
  if (json === undefined || json.length <= PERSISTED_TOOL_INPUT_CHARS) return input;
  const cut = cutStrings(input);
  if (JSON.stringify(cut).length <= PERSISTED_TOOL_INPUT_CHARS) return cut;
  const canonical = canonicalJson(input);
  const toolId = (input as { toolId?: unknown }).toolId;
  const standIn: TruncatedToolInput = { [TRUNCATED_INPUT_KEY]: 1, reason: 'tool input over the persisted limit',
    ...(typeof toolId === 'string' ? { toolId } : {}), inputSha256: sha256Hex(canonical),
    originalChars: canonical.length, originalBytes: utf8Bytes(canonical), keptChars: PERSISTED_TOOL_INPUT_CHARS,
    preview: canonical.slice(0, PERSISTED_TOOL_INPUT_CHARS) };
  return standIn;
}

const projected = new WeakMap<AgentEvent, AgentEvent>();

/**
 * One event's persisted form, without the chunk-run rule (which needs its neighbours). Writers
 * that append a single event use this; whole-array writers use {@link persistedEvents}.
 * @complexity O(event bytes) once per event object, then O(1) from the memo.
 */
export function persistedEvent(event: AgentEvent): AgentEvent {
  const known = projected.get(event);
  if (known) return known;
  let result: AgentEvent = event;
  if (event.kind === 'raw' && typeof event.line === 'string') {
    const line = cutString(event.line, PERSISTED_RAW_LINE_CHARS);
    if (line !== event.line) result = { ...event, line };
  } else if (event.kind === 'tool_use') {
    const input = persistedToolInput(event.input);
    const bridgeInput = event.bridgeCall ? persistedToolInput(event.bridgeCall.input) : undefined;
    if (input !== event.input || (event.bridgeCall && bridgeInput !== event.bridgeCall.input)) {
      result = { ...event, input, ...(event.bridgeCall ? { bridgeCall: { ...event.bridgeCall, input: bridgeInput } } : {}) };
    }
  }
  projected.set(event, result);
  if (result !== event) projected.set(result, result);
  return result;
}

const isChunk = (event: AgentEvent | undefined): event is Extract<AgentEvent, { kind: 'raw' }> =>
  event?.kind === 'raw' && typeof event.line === 'string' && event.line.length === RAW_CHUNK_CHARS;

/** One marker per dropped run, memoized on the run's first chunk and its extent so it is reference-stable. */
const runMarkers = new WeakMap<AgentEvent, Map<string, AgentEvent>>();
function chunkRunMarker({ first, events, characters }: { first: AgentEvent; events: number; characters: number }): AgentEvent {
  let byExtent = runMarkers.get(first);
  if (!byExtent) { byExtent = new Map(); runMarkers.set(first, byExtent); }
  const key = `${events}:${characters}`;
  let marker = byExtent.get(key);
  if (!marker) {
    marker = { kind: 'raw', line: `${RAW_CHUNKS_DROPPED_MARKER} ${events} events, ${characters} characters of an over-long`
      + ' provider line were dropped; any image they carried is kept in its tool result]' };
    byExtent.set(key, marker);
  }
  return marker;
}

/**
 * The events a writer stores. Returns `events` itself when nothing changes.
 * @complexity O(n) per call plus O(event bytes) once per new event object; reference-stable.
 */
export function persistedEvents(events: readonly AgentEvent[]): readonly AgentEvent[] {
  let out: AgentEvent[] | null = null;
  for (let index = 0; index < events.length; index++) {
    const event = events[index]!;
    if (isChunk(event)) {
      let end = index;
      while (isChunk(events[end + 1])) end++;
      // The tail is the one raw line directly after the last exact-size chunk, if any. A line that
      // was an exact multiple of the chunk size has no tail, so its next raw line is lost too; that
      // is one diagnostic line in 65,536 and is accepted.
      if (events[end + 1]?.kind === 'raw') end++;
      let characters = 0;
      for (let at = index; at <= end; at++) characters += (events[at] as { line: string }).line.length;
      out ??= events.slice(0, index);
      out.push(chunkRunMarker({ first: event, events: end - index + 1, characters }));
      index = end;
      continue;
    }
    const next = persistedEvent(event);
    if (next !== event) out ??= events.slice(0, index);
    out?.push(next);
  }
  return out ?? events;
}
