/**
 * @module ai-trace/capture
 * Applies the capture mode and redaction before any text reaches a sink. Redaction reuses the
 * engine's lexical scrubber (`@jini-ai/core` `redactSecretsWithCounts`): credential shapes,
 * emails, phones, Luhn-valid cards. It does NOT detect names, addresses or business secrets —
 * that is why `metadata` (char counts only) exists and is the recommended default for prompts
 * that may hold customer data.
 */
import { redactSecretsWithCounts } from '../../redact.js';
import type { AiCapturedText, AiContentCapture } from './types.js';

export const DEFAULT_MAX_CAPTURED_CHARS = 16_000;

/** Longest error message kept without full capture: one can quote what it failed on. */
export const ERROR_TEXT_LIMIT = 512;

export interface CaptureTextOptions {
  readonly mode?: AiContentCapture | undefined;
  readonly maxChars?: number | undefined;
  /** Host-known secrets (API keys in env, tokens) masked exactly before the lexical rules run. */
  readonly exactSecrets?: ReadonlyArray<string | undefined | null> | undefined;
}

/** UTF-8 size without allocating an encoded copy: captures can be tens of megabytes. */
export function utf8ByteLength({ text }: { text: string }): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length
      && text.charCodeAt(index + 1) >= 0xdc00 && text.charCodeAt(index + 1) <= 0xdfff) { bytes += 4; index += 1; }
    else bytes += 3;
  }
  return bytes;
}

// Prefer inline encoded bytes and accept only valid saved byte counts.
export function traceImageBytes(block: { data?: unknown; byteLength?: unknown }): number {
  if (typeof block.data === 'string') return utf8ByteLength({ text: block.data });
  if (typeof block.byteLength === 'number' && Number.isSafeInteger(block.byteLength) && block.byteLength >= 0) {
    return block.byteLength;
  }
  return 0;
}

/** Images a tool result carried, and the encoded inline or saved image bytes. Unknown shapes are
 * ignored: `media` crosses the wire as `unknown` and a trace must not fail on a malformed block. */
export function mediaSummary({ media }: { media: unknown }): { imageCount: number; imageBytes: number } | undefined {
  if (!Array.isArray(media)) return undefined;
  let imageCount = 0;
  let imageBytes = 0;
  for (const item of media) {
    if (item === null || typeof item !== 'object') continue;
    const block = item as { type?: unknown; mimeType?: unknown; data?: unknown; byteLength?: unknown };
    const isImage = block.type === 'image' || (typeof block.mimeType === 'string' && block.mimeType.startsWith('image/'));
    if (!isImage) continue;
    imageCount += 1;
    imageBytes += traceImageBytes(block);
  }
  return imageCount === 0 ? undefined : { imageCount, imageBytes };
}

/**
 * Original capture-mode contract:
 * `off` → `null`; `metadata` → `{ chars }`; `full` → redacted (then truncated) text plus counts.
 * Metadata also tracks the original UTF-8 byte size now, so payload budgets can be measured without storing content.
 */
export function captureText({ text }: { text: string | null | undefined }, { mode = 'metadata', maxChars = DEFAULT_MAX_CAPTURED_CHARS, exactSecrets = [] }: CaptureTextOptions = {}): AiCapturedText | null {
  if (mode === 'off' || text === null || text === undefined) return null;
  if (mode === 'metadata') return { chars: text.length, bytes: utf8ByteLength({ text }) };
  return captureFullText({ text, maxChars, exactSecrets });
}

// Redact before truncating: a cut through a secret would leave a prefix no rule matches.
function captureFullText({ text, maxChars, exactSecrets }: { text: string; maxChars: number; exactSecrets: ReadonlyArray<string | undefined | null> }): AiCapturedText {
  const { redacted, counts } = redactSecretsWithCounts({ input: text }, { exactSecrets });
  const truncated = redacted.length > maxChars;
  return {
    chars: text.length,
    bytes: utf8ByteLength({ text }),
    text: truncated ? redacted.slice(0, maxChars) : redacted,
    ...(truncated ? { truncated } : {}),
    ...(Object.keys(counts).length ? { redactions: counts } : {}),
  };
}

/** Tool inputs arrive as objects; stringify once so capture/redaction sees the same text a backend would. */
export function stringifyForCapture({ value }: { value: unknown }): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}
