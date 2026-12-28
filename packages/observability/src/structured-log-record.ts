import type { DecodedLogLine, LogDecoder } from "./log-buffer.js";

const MAX_DECODED_CHARS = 65_536;

function parseJson(message: string): unknown {
  try {
    return JSON.parse(message) as unknown;
  } catch {
    // Console output can contain partial JSON, especially from a child process that just exited.
    return undefined;
  }
}

function isErrorCode(value: unknown): value is string | null {
  return value === null || typeof value === "string" && /^[A-Z][A-Z0-9_]{0,63}$/.test(value);
}

type Envelope = { event: string; errorCode: string | null; message: string; meta?: unknown; error?: string };

function isEnvelope(value: unknown, level: string): value is Envelope {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  // Admit only this envelope shape. The captured console method remains the level authority.
  return record.level === level && typeof record.event === "string" && /^[a-z][a-z0-9.]{0,63}$/.test(record.event)
    && typeof record.message === "string"
    && isErrorCode(record.errorCode)
    && (record.error === undefined || typeof record.error === "string");
}

/** Decodes a line written by `createJsonConsoleLogger`, so its event and error code are kept as
 * fields. Any other line is left alone (`undefined`). A `LogDecoder`. */
export const readStructuredLogRecord: LogDecoder = ({ message, level }): DecodedLogLine | undefined => {
  // Ordinary console output is common, and unusually large lines should go straight to the cap.
  if (!message.startsWith('{"level":') || message.length > MAX_DECODED_CHARS) return undefined;
  const record = parseJson(message);
  if (!isEnvelope(record, level)) return undefined;
  try {
    const details = [record.message, record.meta === undefined ? undefined : JSON.stringify(record.meta), record.error];
    return { event: record.event, errorCode: record.errorCode, message: details.filter(Boolean).join(" ") };
  } catch (error) {
    // Deeply nested meta parses but overflows the stringifier; keep such a line as plain text.
    if (!(error instanceof RangeError)) throw error;
    return undefined;
  }
};
