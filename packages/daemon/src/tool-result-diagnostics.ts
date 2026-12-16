import { isNonArrayRecord } from "@jini-ai/core/records";

/** Audit writers must store exact chunks in blobs and retain resolvable references separately.
 * This port deliberately cannot masquerade as the inline RunByteJournal contract. */
export interface StdoutJournalBlobPort {
  /** Buffer chunks remain bytes, including UTF-8 characters split at OS read boundaries. */
  record(input: { runId: string; chunk: string | Uint8Array }, options?: Record<string, never>): Promise<void>;
}

function imageSummary(value: Record<string, unknown>): Record<string, unknown> | undefined {
  if (value.type !== 'image') return undefined;
  if (typeof value.mimeType === 'string' && typeof value.data === 'string') {
    return { ...value, data: `[image ${value.mimeType}; ${value.data.length} base64 characters]` };
  }
  const source = value.source;
  if (typeof source !== 'object' || source === null) return undefined;
  const image = source as Record<string, unknown>;
  if (image.type !== 'base64' || typeof image.data !== 'string' || typeof image.media_type !== 'string') return undefined;
  return { ...value, source: { ...image, data: `[image ${image.media_type}; ${image.data.length} base64 characters]` } };
}

/**
 * Longest line the diagnostic framer reassembles. A CLI writes each JSONL frame as one line, but the
 * OS hands it over in pipe-sized pieces (64 KiB on macOS and Linux), so a 400 KB screenshot frame
 * arrives as seven chunks. Framing must rejoin them before projecting: projecting a piece instead
 * of a line cannot parse it, and every piece then lands in the run log with its base64 intact.
 * It is the parser's own line limit (8 MiB, above the largest real frame measured, a 6.1 MB tool
 * input): a longer line is rejected by the parser anyway, so buffering it here would only hold up to
 * that much more memory per channel for a line nothing reads.
 * The daemon may import only @jini-ai/core and @jini-ai/protocol (guard rule L5), so the value is
 * repeated here rather than imported from agent-runtime; tool-result-diagnostics.f1.test.ts pins it
 * to agent-runtime's MAX_STREAM_LINE_CHARS so the two cannot drift.
 */
export const DEFAULT_DIAGNOSTIC_LINE_MAX_CHARS = 8 * 1024 * 1024;

/**
 * Longest single text value a diagnostic copy keeps. The parser has already turned the frame into
 * typed events (text, tool_use, tool_result) that keep the full value, so this copy only has to
 * carry what a reader needs to diagnose the CLI: frame types, statuses, error messages. 16 KiB keeps
 * any error text and stack trace whole while stopping a 6 MB tool input from being stored twice.
 */
export const DIAGNOSTIC_TEXT_MAX_CHARS = 16 * 1024;

/** Strings at least this long that are pure base64 are image or file bytes, not diagnostics. */
const BASE64_MIN_CHARS = 1024;
const BASE64_TEXT = /^[A-Za-z0-9+/=\r\n]+$/;
const DATA_URL = /^data:([\w.+-]+\/[\w.+-]+);base64,/;

/** The notice that replaces a line over the framing limit. It names the size so the loss is never silent. */
export function oversizedLineNotice({ chars, maxChars }: { chars: number; maxChars: number }, _options = {}): string {
  return `[jini] agent output line of ${chars} characters exceeded the ${maxChars}-character diagnostic line limit; its text is not kept in the run log`;
}

/**
 * The first `max` UTF-16 code units of `text`, one fewer if that would split a surrogate pair: half
 * a pair is not a character, and serializes as a lone surrogate (U+FFFD once encoded).
 */
export function sliceWholeChars(text: string, max: number): string {
  const end = max > 0 && max < text.length && isHighSurrogate(text.charCodeAt(max - 1)) ? max - 1 : max;
  return text.slice(0, end);
}

/** The last `max` UTF-16 code units of `text`, one fewer if that would start inside a surrogate pair. */
export function sliceWholeTail(text: string, max: number): string {
  if (text.length <= max) return text;
  const start = text.length - max;
  return text.slice(isHighSurrogate(text.charCodeAt(start - 1)) ? start + 1 : start);
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

/** Shortens one text value, saying how much was cut. */
function boundText(text: string): string {
  if (text.length <= DIAGNOSTIC_TEXT_MAX_CHARS) return text;
  const kept = sliceWholeChars(text, DIAGNOSTIC_TEXT_MAX_CHARS);
  return `${kept}… [jini: truncated, kept ${kept.length} of ${text.length} characters]`;
}

/** Base64 payloads and data URLs become a one-line summary; other long text is shortened. */
function boundString(text: string): string {
  const dataUrl = DATA_URL.exec(text);
  if (dataUrl) return `[data URL ${dataUrl[1]}; ${text.length} characters]`;
  if (text.length >= BASE64_MIN_CHARS && BASE64_TEXT.test(text)) return `[base64 data; ${text.length} characters]`;
  return boundText(text);
}

/** Redacts only recognized image fields, including JSON-encoded tool-result content. Every other
 * string is bounded, not redacted: keys, numbers and short strings (types, statuses, error messages)
 * stay exactly as sent.
 * @complexity O(n) frame bytes, bounded by the framing limit before parsing. */
function summarizeImages(_key: string, value: unknown): unknown {
  if (typeof value === 'string') return _key === 'content' ? projectDiagnosticFrame({ line: value }) : boundString(value);
  const candidate = { value };
  if (!isNonArrayRecord(candidate)) return value;
  return imageSummary(candidate.value) ?? value;
}

/**
 * Projects one complete diagnostic frame; ordinary non-JSON output remains byte-identical up to the
 * 16 KiB string bound, and past it is cut with a note the same way as a long string. JSON keeps its
 * structure, with images summarized and long strings bounded.
 */
export function projectDiagnosticFrame({ line }: { line: string }, { maxFrameChars = DEFAULT_DIAGNOSTIC_LINE_MAX_CHARS }: { maxFrameChars?: number } = {}): string {
  if (line.length > maxFrameChars) return oversizedLineNotice({ chars: line.length, maxChars: maxFrameChars });
  let parsed: unknown;
  try { parsed = JSON.parse(line); } catch { return boundString(line); }
  return JSON.stringify(parsed, summarizeImages);
}

/** Bounded JSONL framing: split chunks are held until complete, tails flush at close.
 * Oversized lines produce one notice naming their size and are discarded through their newline.
 * @complexity O(n) total input characters; O(maxFrameChars) retained carry, no per-chunk joins. */
export function createToolResultDiagnosticProjection(_input: Record<string, never>, { maxFrameChars = DEFAULT_DIAGNOSTIC_LINE_MAX_CHARS }: { maxFrameChars?: number } = {}) {
  if (!Number.isSafeInteger(maxFrameChars) || maxFrameChars < 1) throw new Error('diagnostic frame limit must be a positive integer');
  let parts: string[] = [];
  let size = 0;
  // Once size exceeds the cap, retain no fragments until finish resets the line; only the count
  // survives, for the notice.
  function append(part: string): void {
    size += part.length;
    if (size > maxFrameChars) { parts = []; return; }
    if (part.length > 0) parts.push(part);
  }
  function finish(): string {
    const line = size > maxFrameChars ? oversizedLineNotice({ chars: size, maxChars: maxFrameChars }) : projectDiagnosticFrame({ line: parts.join('') }, { maxFrameChars });
    parts = []; size = 0;
    return line;
  }
  return {
    feed({ chunk }: { chunk: string }, _options = {}): string {
      const completed: string[] = [];
      let start = 0;
      for (let end = chunk.indexOf('\n'); end !== -1; end = chunk.indexOf('\n', start)) {
        append(chunk.slice(start, end)); completed.push(finish(), '\n'); start = end + 1;
      }
      append(chunk.slice(start));
      return completed.join('');
    },
    flush(_input: Record<string, never>, _options = {}): string { return size > 0 ? finish() : ''; },
  };
}
