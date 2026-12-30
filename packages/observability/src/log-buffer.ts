import { Buffer } from "node:buffer";
import type { ConsoleTeeBuffer } from "./console-tee.js";
import type { ServerLogMetadata } from "@jini-ai/core/contracts/site/platform-server-logs";
import { orFallbackSync } from "@jini-ai/core/errors/idioms";
import { redactErrorText } from "@jini-ai/core/redaction";
import { redactSecretShapes } from "./core/secrets-only.js";

export type LogInput = Parameters<ConsoleTeeBuffer["append"]>[0];

/** The text masking a buffer or file applies; `redactLogText` unless the host passes its own. */
export type LogRedactor = (required: { text: string }) => string;

/** What a decoder read out of one captured line. */
export interface DecodedLogLine {
  readonly message: string;
  readonly event?: string;
  readonly errorCode?: string | null;
}

/** Reads a structured line back into fields. `undefined` keeps the line as it is. */
export type LogDecoder = (required: { level: LogInput["level"]; message: string }) => DecodedLogLine | undefined;

export interface LogEntry extends LogInput {
  /** Set by a buffer's `decode` option. */
  readonly event?: string;
  readonly errorCode?: string | null;
  /** Process-local sequence within this buffer. */
  readonly seq: number;
  readonly at: string;
}

export interface LogBufferOptions {
  readonly maxEntries?: number;
  /** Cap on the combined UTF-8 JSONL representation, including record metadata and delimiters. */
  readonly maxBytes?: number;
  readonly now?: () => Date;
  /** Replaces the default masking of source, message and ids. It must mask secrets itself. */
  readonly redact?: LogRedactor;
  /** Applied to each line; the decoded message is masked again, since escaping can hide a secret. */
  readonly decode?: LogDecoder;
  /** Longer messages are cut and say how much was left out. Unlimited by default. */
  readonly maxMessageLength?: number;
}

export interface SubscribableLogBuffer extends LogBuffer {
  /** Called with each new (redacted) entry; returns unsubscribe. A throwing listener never breaks
   * the append; it is counted, since the buffer may be capturing the console it would log to. */
  subscribe(required: { listener: (entry: LogEntry) => void }): () => void;
  /** How many listener calls threw. */
  listenerFailureCount(): number;
}

export interface LogBuffer {
  /** Redacts and returns the entry. One larger than the byte cap is kept cut short, and is omitted only
   * when not even that fits. */
  append(input: LogInput): LogEntry;
  /** A snapshot of immutable entries, oldest first. */
  entries(): readonly LogEntry[];
  /** How many entries were cut to fit. */
  readonly cutCount?: () => number;
}

export function validateLogLimit(name: string, value: number, minimum = 1): void {
  if (!Number.isSafeInteger(value) || value < minimum) {
    throw new RangeError(`${name} must be a safe integer >= ${minimum}`);
  }
}

/** The core masking function reads this much of one text and leaves off the rest. */
const MASKED_CHARS = 65_536;

/** Credential values first, then the core masking function, which also masks contact details and writes a
 * user folder as `~`. Ids, times, ports and version numbers stay readable. A very long text is cut, and
 * says so. */
export function redactLogText(text: string): string {
  const shaped = redactSecretShapes({ text, policy: {} }).text;
  const masked = redactErrorText({ text: shaped });
  return shaped.length > MASKED_CHARS ? `${masked} [cut]` : masked;
}

/** Only the ids that are there, each passed through `masked`.
 * The same rule applies to release and environment metadata. */
export function logMetadataOf(
  { errorId, runId, traceId, spanId, release, environment }: ServerLogMetadata, masked: (text: string) => string | undefined,
): ServerLogMetadata {
  const present = Object.entries({ errorId, runId, traceId, spanId, release, environment })
    .filter((entry): entry is [string, string] => entry[1] !== undefined);
  const result: Record<string, string> = {};
  for (const [name, value] of present) {
    const safe = masked(value);
    if (safe !== undefined) result[name] = safe;
  }
  return result;
}

export function redactLogInput(input: LogInput, redact: (text: string) => string = redactLogText): LogInput {
  const { level, source, message } = input;
  return { level, source: redact(source), message: redact(message), ...logMetadataOf(input, redact) };
}

function capMessage(message: string, maxLength: number | undefined): string {
  if (maxLength === undefined || message.length <= maxLength) return message;
  return `${message.slice(0, maxLength)}… [truncated ${message.length - maxLength} chars]`;
}

export interface EncodedLogEntry {
  readonly line: string;
  readonly bytes: number;
}

export function encodeLogEntry(entry: LogEntry): EncodedLogEntry {
  const line = `${JSON.stringify(entry)}\n`;
  return { line, bytes: Buffer.byteLength(line) };
}

/** Ends any text that was cut to fit a size limit. */
export const CUT_MARKER = " [cut]";

/** A record ready to be stored: `cut` says part of it was left out to fit. */
export interface FittedLogRecord<T> extends EncodedLogEntry {
  readonly record: T;
  readonly cut: boolean;
}

const isHighSurrogate = (code: number): boolean => code >= 0xd800 && code <= 0xdbff;

/** The longest start of `text` that fits once marked, or `undefined` when the marker alone does not.
 * `text` must be masked already, so that a cut cannot leave part of a secret unrecognised. */
export function cutToFit<T>(
  { text, maxBytes, encode }: { text: string; maxBytes: number; encode: (text: string) => FittedLogRecord<T> },
): FittedLogRecord<T> | undefined {
  const at = (length: number) => {
    // Never half of a surrogate pair.
    const end = isHighSurrogate(text.charCodeAt(length - 1)) ? length - 1 : length;
    return encode(`${text.slice(0, end)}${CUT_MARKER}`);
  };
  if (at(0).bytes > maxBytes) return undefined;
  let low = 0;
  let high = text.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (at(middle).bytes <= maxBytes) low = middle;
    else high = middle - 1;
  }
  return at(low);
}

/** One record as a line of at most `maxBytes`. One that is too big loses its `fields` and the host's
 * `extraKeys` first, then the end of its message. */
export function fitLogEntry<T extends LogEntry & { readonly fields?: unknown }>(
  record: T, maxBytes: number, { extraKeys = [] }: { extraKeys?: readonly string[] } = {},
): FittedLogRecord<T> | undefined {
  const fitted = (next: T, cut: boolean) => ({ record: next, cut, ...encodeLogEntry(next) });
  const whole = fitted(record, false);
  if (whole.bytes <= maxBytes) return whole;
  const bare = withoutHostValues(record, extraKeys);
  const shorter = fitted(bare, true);
  if (bare !== record && shorter.bytes <= maxBytes) return shorter;
  return cutToFit({ text: record.message, maxBytes, encode: message => fitted({ ...bare, message }, true) });
}

function withoutHostValues<T extends { readonly fields?: unknown }>(record: T, extraKeys: readonly string[]): T {
  if (record.fields === undefined && extraKeys.length === 0) return record;
  const bare = record.fields === undefined ? { ...record } : { ...record, fields: CUT_MARKER.trim() };
  for (const key of extraKeys) Reflect.deleteProperty(bare, key);
  return bare;
}

/** The console tee can pass a record it has redacted straight to both destinations. */
export function createLogBufferCapture({
  maxEntries = 2_000, maxBytes = 2_000_000, now = () => new Date(), redact, decode, maxMessageLength,
}: LogBufferOptions = {}) {
  validateLogLimit("maxEntries", maxEntries);
  validateLogLimit("maxBytes", maxBytes);
  if (maxMessageLength !== undefined) validateLogLimit("maxMessageLength", maxMessageLength);
  const mask = redact ? (text: string) => redact({ text }) : redactLogText;
  const listeners = new Set<(entry: LogEntry) => void>();
  const slots: ({ entry: LogEntry; bytes: number } | undefined)[] = [];
  let head = 0;
  let count = 0;
  let totalBytes = 0;
  let seq = 0;
  let cuts = 0;
  let listenerFailures = 0;

  function keep({ record, bytes, cut }: FittedLogRecord<LogEntry>): void {
    while (count === maxEntries || totalBytes + bytes > maxBytes) {
      totalBytes -= slots[head]!.bytes;
      slots[head] = undefined;
      head = (head + 1) % maxEntries;
      count -= 1;
    }
    slots[(head + count) % maxEntries] = { entry: Object.freeze(record), bytes };
    count += 1;
    totalBytes += bytes;
    if (cut) cuts += 1;
  }

  function decoded(input: LogInput): LogInput & Pick<LogEntry, "event" | "errorCode"> {
    const line = decode?.({ level: input.level, message: input.message });
    if (!line) return input;
    const { event, errorCode, message } = line;
    return {
      ...input, message: mask(message),
      ...(event === undefined ? {} : { event: mask(event) }),
      ...(errorCode === undefined ? {} : { errorCode }),
    };
  }

  function store(input: LogInput & Pick<LogEntry, "event" | "errorCode">): { entry: LogEntry } {
    const entry = Object.freeze({ seq: ++seq, at: now().toISOString(), ...input, message: capMessage(input.message, maxMessageLength) });
    const fitted = fitLogEntry(entry, maxBytes);
    if (fitted !== undefined) keep(fitted);
    for (const listener of listeners) {
      orFallbackSync({ work: () => listener(entry), fallback: undefined, step: "Notify a log subscriber" },
        { observe: () => { listenerFailures += 1; } });
    }
    return { entry };
  }

  /** `entry` is whole even when the buffer keeps it cut: another destination may have room. */
  function appendRedacted(input: LogInput): { entry: LogEntry } {
    return store(decoded(input));
  }

  const buffer: SubscribableLogBuffer = {
    // Decode before masking: a masked line may no longer parse.
    append: input => {
      const line = decoded(input);
      return store({ ...line, ...redactLogInput(line, mask) }).entry;
    },
    subscribe({ listener }) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    listenerFailureCount: () => listenerFailures,
    entries: () => Array.from({ length: count }, (_, index) => slots[(head + index) % maxEntries]!.entry),
    cutCount: () => cuts,
  };
  return { buffer, appendRedacted };
}

/** Creates an in-memory ring with fixed entry and byte caps. */
export function createLogBuffer(options: LogBufferOptions = {}): SubscribableLogBuffer {
  return createLogBufferCapture(options).buffer;
}
