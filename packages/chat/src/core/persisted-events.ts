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
 * 1. A chunk run (raw lines of exactly {@link RAW_CHUNK_CHARS} UTF-16 units, plus the next raw line,
 *    its tail; other events may sit between them) is reassembled and parsed as JSONL. It is dropped,
 *    leaving one short raw marker that names each frame's item id, tool and the run's bytes, only
 *    when every frame's content is stored elsewhere: an `item.completed` whose `tool_result` (or an
 *    `item.started` whose `tool_use`) the message holds under the same id. An `mcp_tool_call` frame
 *    with no such copy has the parser's events rebuilt from it first. Anything else (a run that does
 *    not parse, is still growing, or holds the only copy of other content) is kept untouched.
 * 2. Any other raw line over {@link PERSISTED_RAW_LINE_CHARS} keeps its head plus a marker suffix.
 *    Persisted raw lines are diagnostics: `durable-projection.ts` looks for a short resume error.
 * 3. A `tool_use` (or `bridgeCall`) input whose JSON exceeds {@link PERSISTED_TOOL_INPUT_CHARS} has
 *    its long strings cut, see {@link persistedToolInput}.
 * Tool results, images included, are kept whole: renderers show them and continuation replays them.
 *
 * The projection must be stable for checkpoint deltas (`checkpoint-delta.ts` compares the saved
 * prefix by reference first): an unchanged input event maps to the same output object on every
 * call, and a chunk run's marker depends only on the run and on which ids the message holds, so
 * appending events changes no earlier output except a run that is still growing, or one whose
 * structured copy arrives later (its rebuilt events then give way to the real ones). It is idempotent: projecting persisted
 * events returns them unchanged.
 */
import type { AgentEvent, ToolResultMediaBlock } from '@jini-ai/core/contracts/site/chat-core';
import { sanitizeUntrustedText } from '@jini-ai/core/text';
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

const isRaw = (event: AgentEvent | undefined): event is Extract<AgentEvent, { kind: 'raw' }> =>
  event?.kind === 'raw' && typeof event.line === 'string';
/** A chunk is a raw line of exactly {@link RAW_CHUNK_CHARS} UTF-16 units, as JS `.length` counts them
 * (the runtime cut there). SQLite's `length()` counts code points, so it can never be the test. */
const isChunk = (event: AgentEvent | undefined): event is Extract<AgentEvent, { kind: 'raw' }> =>
  isRaw(event) && event.line.length === RAW_CHUNK_CHARS;

type JsonRecord = Record<string, unknown>;
const record = (value: unknown): JsonRecord | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as JsonRecord : undefined;

/** One JSONL frame of a reassembled run, reduced to what decides whether its chunks may go. */
interface RunFrame {
  readonly type: string;
  readonly id?: string;
  readonly itemType?: string;
  /** The tool_use name Codex's parser gives this item (`mcp__<server>__<tool>` for an MCP call),
   * or undefined for an item type it emits no tool_use for. */
  readonly toolName?: string;
}

/** A chunk run: where its raw parts sit, and its frames when the parts reassemble to JSONL. */
interface ChunkRun {
  /** Index of the last event the run spans (a chunk, or the tail raw line). */
  readonly end: number;
  /** Indexes of the run's raw parts; the non-raw events between them are not part of it. */
  readonly parts: readonly number[];
  /** Frames of the reassembled text, or undefined when it does not parse as JSONL. */
  readonly frames?: readonly RunFrame[];
  readonly bytes: number;
}

function runFrame(line: string): RunFrame | undefined {
  let parsed: unknown;
  try { parsed = JSON.parse(line); } catch { return undefined; }
  const frame = record(parsed);
  if (!frame || typeof frame.type !== 'string') return undefined;
  const item = record(frame.item);
  if (!item) return { type: frame.type };
  const id = typeof item.id === 'string' ? item.id : undefined;
  const itemType = typeof item.type === 'string' ? item.type : undefined;
  const toolName = parserToolName(item, itemType);
  return { type: frame.type, ...(id === undefined ? {} : { id }), ...(itemType === undefined ? {} : { itemType }), ...(toolName ? { toolName } : {}) };
}

/** The name `defs/codex/event-stream.ts` gives the tool_use for an item; a stored copy must match it. */
function parserToolName(item: JsonRecord, itemType: string | undefined): string | undefined {
  switch (itemType) {
    case 'mcp_tool_call': {
      const tool = typeof item.tool === 'string' && item.tool.trim() ? item.tool.trim() : 'call';
      return `mcp__${typeof item.server === 'string' ? item.server : 'external'}__${tool}`;
    }
    case 'command_execution': return 'Bash';
    case 'file_change': return 'apply_patch';
    case 'todo_list': return 'TodoWrite';
    case 'collab_tool_call': return typeof item.tool === 'string' ? item.tool : 'collab_tool_call';
    default: return undefined;
  }
}

/** Every line of `text` parsed as a frame, or undefined if any line does not parse. A run can hold
 * more than one JSONL line: the runtime chunked its input, not its lines. */
function framesOf(text: string): RunFrame[] | undefined {
  const frames: RunFrame[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const frame = runFrame(line);
    if (!frame) return undefined;
    frames.push(frame);
  }
  return frames.length > 0 ? frames : undefined;
}

/** Parsed runs, memoized on the first chunk and the run's extent, so a checkpoint that re-projects
 * the same streamed events does not re-join and re-parse megabytes each time. */
const runCache = new WeakMap<AgentEvent, Map<string, ChunkRun>>();

/**
 * The chunk run starting at `start`: consecutive chunks, then the one raw line after the last
 * chunk (its tail). Non-raw events between parts do not end the run: the runtime interleaves
 * other events with a long line's chunks. When the run with its tail does not parse, the run
 * without it is tried, for a line that was an exact multiple of the chunk size and has no tail.
 * @complexity O(run characters) on first sight, O(run events) from the memo.
 */
function chunkRun(events: readonly AgentEvent[], start: number): ChunkRun {
  const chunks: number[] = [start];
  let tail: number | undefined;
  for (let at = start + 1; at < events.length; at++) {
    const event = events[at];
    if (!isRaw(event)) continue;
    if (isChunk(event)) { chunks.push(at); continue; }
    tail = at;
    break;
  }
  const first = events[start]!;
  const key = `${chunks.length}:${tail === undefined ? '' : tail - start}:${chunks.at(-1)! - start}`;
  let byExtent = runCache.get(first);
  const known = byExtent?.get(key);
  if (known) return known;
  const text = (indexes: readonly number[]) => indexes.map(index => (events[index] as { line: string }).line).join('');
  const withTail = tail === undefined ? undefined : [...chunks, tail];
  let run: ChunkRun | undefined;
  for (const parts of withTail ? [withTail, chunks] : [chunks]) {
    const joined = text(parts);
    const frames = framesOf(joined);
    if (frames) { run = { end: parts.at(-1)!, parts, bytes: utf8Bytes(joined), frames }; break; }
  }
  // Unparseable: the whole run, tail included, is kept as it came, so no part of it is cut.
  const all = withTail ?? chunks;
  run ??= { end: all.at(-1)!, parts: all, bytes: 0 };
  if (!byExtent) { byExtent = new Map(); runCache.set(first, byExtent); }
  byExtent.set(key, run!);
  return run!;
}

/**
 * The tool events one attempt of a message holds: tool_use names by id, and tool_result ids. These
 * are the structured copies a chunk run may duplicate. Copies are per attempt because Codex item ids
 * are per-process counters (`item_5`), and a durable continuation runs a new process into the same
 * message: attempt 1's `item_5` says nothing about attempt 2's.
 */
interface StructuredCopies { readonly uses: Map<string, string>; readonly results: Set<string> }
const isAttemptStart = (event: AgentEvent): boolean => event.kind === 'status' && event.code === 'run_recovering';

/** One {@link StructuredCopies} per attempt segment; `run_recovering` status events separate them. */
function structuredCopies(events: readonly AgentEvent[]): StructuredCopies[] {
  const segments: StructuredCopies[] = [{ uses: new Map(), results: new Set() }];
  for (const event of events) {
    if (isAttemptStart(event)) segments.push({ uses: new Map(), results: new Set() });
    const segment = segments.at(-1)!;
    if (event.kind === 'tool_use') segment.uses.set(event.id, event.name);
    else if (event.kind === 'tool_result') segment.results.add(event.toolUseId);
  }
  return segments;
}

/** What happens to one frame: its copy is already stored, or the parser's event is rebuilt from it. */
type FrameFate = 'stored' | 'rebuilt';

/** Whether a frame's content is held elsewhere, and if not, whether it can be rebuilt from it.
 * Undefined means neither: the run is the only copy and must be kept. */
function frameFate(frame: RunFrame, copies: StructuredCopies): FrameFate | undefined {
  if (frame.id === undefined) return undefined;
  // The same id and the same tool name: an id alone can belong to another call (see StructuredCopies).
  // A tool_result carries no name, so its tool_use in the same attempt must carry the frame's.
  const sameCall = frame.toolName !== undefined && copies.uses.get(frame.id) === frame.toolName;
  if (frame.type === 'item.completed' && sameCall && copies.results.has(frame.id)) return 'stored';
  if ((frame.type === 'item.started' || frame.type === 'item.updated') && sameCall) return 'stored';
  if (frame.itemType === 'mcp_tool_call' && (frame.type === 'item.completed' || frame.type === 'item.started')) return 'rebuilt';
  return undefined;
}

function frameText(frame: RunFrame, fate: FrameFate): string {
  const what = frame.type === 'item.completed' ? 'tool_result' : 'tool_use';
  const tool = frame.toolName ?? frame.itemType ?? 'item';
  return `${frame.type} ${tool} ${frame.id}: ${what} ${fate === 'stored' ? 'already stored' : 'rebuilt from this frame'}`;
}

/** The marker that replaces a dropped run, memoized so it is reference-stable across checkpoints. */
const runMarkers = new WeakMap<AgentEvent, Map<string, AgentEvent>>();
function chunkRunMarker({ first, run, fates }: { first: AgentEvent; run: ChunkRun; fates: readonly FrameFate[] }): AgentEvent {
  let byExtent = runMarkers.get(first);
  if (!byExtent) { byExtent = new Map(); runMarkers.set(first, byExtent); }
  const key = `${run.parts.length}:${run.bytes}:${fates.join(',')}`;
  let marker = byExtent.get(key);
  if (!marker) {
    const frames = run.frames!.map((frame, index) => frameText(frame, fates[index]!)).join('; ');
    marker = { kind: 'raw', line: `${RAW_CHUNKS_DROPPED_MARKER} ${run.parts.length} raw events, ${run.bytes} bytes of over-long provider output; ${frames}]` };
    byExtent.set(key, marker);
  }
  return marker;
}

/** Text of an MCP result's text blocks, and its image blocks as tool-result media. */
function mcpResultParts(result: unknown): { text: string; media: ToolResultMediaBlock[] } {
  const blocks = Array.isArray(record(result)?.content) ? record(result)!.content as unknown[] : [];
  const texts: string[] = [], media: ToolResultMediaBlock[] = [];
  for (const block of blocks.map(record)) {
    if (block?.type === 'text' && typeof block.text === 'string') texts.push(block.text);
    if (block?.type === 'image' && typeof block.data === 'string') {
      media.push({ type: 'image', mimeType: typeof block.mimeType === 'string' ? block.mimeType : 'image/png', data: block.data });
    }
  }
  return { text: texts.join('\n'), media };
}

/**
 * The events Codex's parser (`@jini-ai/agent-runtime`, `defs/codex/event-stream.ts`) emits for an
 * `mcp_tool_call` frame, for a run that is their only copy: the parser only sees whole lines, so a
 * chunked frame never reached it. Images go to `media`, not the content string, so a renderer shows
 * them and the content stays small. A failed call's content is its error text, sanitized as the
 * parser sanitizes it (provider text can carry terminal escapes and secret-like strings). Each event
 * goes through the normal caps.
 */
function rebuiltEvents(line: string, copies: StructuredCopies): AgentEvent[] {
  const item = record(record(JSON.parse(line))?.item)!;
  const frame = runFrame(line)!;
  const id = frame.id!;
  const out: AgentEvent[] = [];
  if (copies.uses.get(id) !== frame.toolName) {
    out.push(persistedEvent({ kind: 'tool_use', id, name: frame.toolName!, input: item.arguments ?? {} }));
    copies.uses.set(id, frame.toolName!);
  }
  if (frame.type === 'item.completed') {
    const isError = item.status !== 'completed';
    const { text, media } = mcpResultParts(item.result);
    const error = record(item.error);
    const failure = (typeof error?.message === 'string' && error.message) || text || 'MCP tool call failed';
    const content = isError ? sanitizeUntrustedText({ text: failure }) : text || (media.length > 0 ? '' : JSON.stringify(item.result ?? ''));
    out.push(persistedEvent({ kind: 'tool_result', toolUseId: id, content, isError, ...(media.length > 0 ? { media } : {}) }));
    copies.results.add(id);
  }
  return out;
}

/** Rebuilt events, memoized on the first chunk with the marker key so repeat projections share them. */
const rebuiltCache = new WeakMap<AgentEvent, Map<string, AgentEvent[]>>();

/**
 * The persisted form of the chunk run at `start`: the marker plus any rebuilt events, then the
 * non-raw events between its parts; or the run's events untouched when it cannot be dropped
 * safely (still growing, not JSONL, or a frame whose content is stored nowhere else).
 */
function persistedRun(events: readonly AgentEvent[], start: number, copies: StructuredCopies): { end: number; out: AgentEvent[] } {
  const run = chunkRun(events, start);
  const between = (): AgentEvent[] => {
    const parts = new Set(run.parts);
    const out: AgentEvent[] = [];
    for (let at = start; at <= run.end; at++) if (!parts.has(at)) out.push(persistedEvent(events[at]!));
    return out;
  };
  const fates = run.frames?.map(frame => frameFate(frame, copies));
  if (!run.frames || !fates || fates.some(fate => fate === undefined)) {
    const out: AgentEvent[] = [];
    for (let at = start; at <= run.end; at++) out.push(isRaw(events[at]) ? events[at]! : persistedEvent(events[at]!));
    return { end: run.end, out };
  }
  const first = events[start]!;
  const marker = chunkRunMarker({ first, run, fates: fates as FrameFate[] });
  let rebuilt: AgentEvent[] = [];
  if (fates.includes('rebuilt')) {
    const key = (marker as { line: string }).line;
    let byKey = rebuiltCache.get(first);
    const known = byKey?.get(key);
    if (known) {
      rebuilt = known;
      for (const event of known) {
        if (event.kind === 'tool_use') copies.uses.set(event.id, event.name);
        if (event.kind === 'tool_result') copies.results.add(event.toolUseId);
      }
    } else {
      const joined = run.parts.map(index => (events[index] as { line: string }).line).join('');
      const lines = joined.split('\n').filter(line => line.trim());
      lines.forEach((line, index) => { if (fates[index] === 'rebuilt') rebuilt.push(...rebuiltEvents(line, copies)); });
      if (!byKey) { byKey = new Map(); rebuiltCache.set(first, byKey); }
      byKey.set(key, rebuilt);
    }
  }
  return { end: run.end, out: [marker, ...rebuilt, ...between()] };
}

/**
 * The events a writer stores. Returns `events` itself when nothing changes.
 * @complexity O(n) per call plus O(event bytes) once per new event object; reference-stable.
 */
export function persistedEvents(events: readonly AgentEvent[]): readonly AgentEvent[] {
  let out: AgentEvent[] | null = null;
  let segments: StructuredCopies[] | undefined;
  let segment = 0;
  for (let index = 0; index < events.length; index++) {
    const event = events[index]!;
    if (isChunk(event)) {
      segments ??= structuredCopies(events);
      const run = persistedRun(events, index, segments[segment]!);
      for (let at = index; at <= run.end; at++) if (isAttemptStart(events[at]!)) segment++;
      const unchanged = run.out.length === run.end - index + 1 && run.out.every((next, at) => next === events[index + at]);
      if (!unchanged) out ??= events.slice(0, index);
      out?.push(...run.out);
      index = run.end;
      continue;
    }
    if (isAttemptStart(event)) segment++;
    const next = persistedEvent(event);
    if (next !== event) out ??= events.slice(0, index);
    out?.push(next);
  }
  return out ?? events;
}
