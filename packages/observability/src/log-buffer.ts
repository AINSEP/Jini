import { Buffer } from "node:buffer";
import type { ConsoleTeeBuffer } from "./console-tee.js";
import { redactErrorText } from "@jini-ai/core/redaction";
import { redactSecretShapes } from "./core/secrets-only.js";

export type LogInput = Parameters<ConsoleTeeBuffer["append"]>[0];

export interface LogEntry extends LogInput {
  /** Process-local sequence within this buffer. */
  readonly seq: number;
  readonly at: string;
}

export interface LogBufferOptions {
  readonly maxEntries?: number;
  /** Cap on the combined UTF-8 JSONL representation, including record metadata and delimiters. */
  readonly maxBytes?: number;
  readonly now?: () => Date;
}

export interface LogBuffer {
  /** Redacts and returns the entry. An entry larger than the byte cap is omitted from the buffer. */
  append(input: LogInput): LogEntry;
  /** A snapshot of immutable entries, oldest first. */
  entries(): readonly LogEntry[];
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

export function redactLogInput({ level, source, message }: LogInput): LogInput {
  return { level, source: redactLogText(source), message: redactLogText(message) };
}

export interface EncodedLogEntry {
  readonly line: string;
  readonly bytes: number;
}

export function encodeLogEntry(entry: LogEntry): EncodedLogEntry {
  const line = `${JSON.stringify(entry)}\n`;
  return { line, bytes: Buffer.byteLength(line) };
}

/** The console tee can pass a record it has redacted straight to both destinations. */
export function createLogBufferCapture({
  maxEntries = 2_000, maxBytes = 2_000_000, now = () => new Date(),
}: LogBufferOptions = {}) {
  validateLogLimit("maxEntries", maxEntries);
  validateLogLimit("maxBytes", maxBytes);
  const slots: ({ entry: LogEntry; bytes: number } | undefined)[] = [];
  let head = 0;
  let count = 0;
  let totalBytes = 0;
  let seq = 0;

  function appendRedacted(input: LogInput): { entry: LogEntry; encoded: EncodedLogEntry } {
    const entry = Object.freeze({ seq: ++seq, at: now().toISOString(), ...input });
    const encoded = encodeLogEntry(entry);
    if (encoded.bytes <= maxBytes) {
      while (count === maxEntries || totalBytes + encoded.bytes > maxBytes) {
        totalBytes -= slots[head]!.bytes;
        slots[head] = undefined;
        head = (head + 1) % maxEntries;
        count -= 1;
      }
      slots[(head + count) % maxEntries] = { entry, bytes: encoded.bytes };
      count += 1;
      totalBytes += encoded.bytes;
    }
    return { entry, encoded };
  }

  const buffer: LogBuffer = {
    append: input => appendRedacted(redactLogInput(input)).entry,
    entries: () => Array.from({ length: count }, (_, index) => slots[(head + index) % maxEntries]!.entry),
  };
  return { buffer, appendRedacted };
}

/** Creates an in-memory ring with fixed entry and byte caps. */
export function createLogBuffer(options: LogBufferOptions = {}): LogBuffer {
  return createLogBufferCapture(options).buffer;
}
