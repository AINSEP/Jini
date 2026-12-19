import { orFallback } from "../errors/idioms.js";
import type { TextReadOptions } from "../net/index.js";

/** Observed response bytes exceeded the configured cap. Extends RangeError for existing catches;
 * invalid cap configuration still throws a plain RangeError. */
export class ResponseLimitExceededError extends RangeError {
  readonly limitBytes: number;

  /** Records the byte ceiling without retaining response content. O(1) time and space. */
  constructor({ limitBytes }: { limitBytes: number }, _options: Record<string, never> = {}) {
    super(`response exceeds the ${limitBytes}-byte limit`);
    this.name = "ResponseLimitExceededError";
    this.limitBytes = limitBytes;
  }
}

type TextReadDetails = { text: string; byteLength: number; truncated: boolean };

type DetailedTextReadInput = {
  response: Response;
  maxResponseBytes: number;
  result: "details";
  onLimit?: "reject" | "truncate";
  strictUtf8?: boolean;
  signal?: AbortSignal;
};
type StreamTextReadOptions = TextReadOptions & {
  onLimit?: "reject" | "truncate";
  signal?: AbortSignal;
};

/**
 * Consumes a response as UTF-8, checking bytes before decoding/retaining each chunk.
 * Details mode reports retained source bytes and truncates only on observed overflow;
 * reaching the cap still requires EOF to establish completeness. Defaults reject overflow
 * and replace malformed UTF-8. A supplied signal interrupts even a stalled read.
 * @throws {RangeError} An invalid cap.
 * @throws {ResponseLimitExceededError} Observed bytes exceed the cap (also a RangeError).
 * @throws {TypeError} Invalid UTF-8 when strict decoding is enabled.
 * Read failures and abort reasons propagate; acquired readers are cancelled on failure
 * and always released. Details mode observes cancellation failures without awaiting cleanup.
 * @complexity O(n) time and retained text for n bytes, bounded by the optional cap.
 * The upstream stream controls the allocation of individual incoming chunks.
 * @example readFetchResponseText({ response, maxResponseBytes: 1024, result: "details", onLimit: "truncate" })
 */
export function readFetchResponseText(input: {
  response: Response;
  maxResponseBytes: number;
  result: "details";
  onLimit?: "reject" | "truncate";
  strictUtf8?: boolean;
  signal?: AbortSignal;
}): Promise<{ text: string; byteLength: number; truncated: boolean }>;
export function readFetchResponseText(
  { response }: { response: Response },
  options?: TextReadOptions & { signal?: AbortSignal },
): Promise<string>;
export async function readFetchResponseText(
  input: { response: Response } | DetailedTextReadInput,
  options: TextReadOptions & { signal?: AbortSignal } = {},
): Promise<string | TextReadDetails> {
  const details = "result" in input && input.result === "details";
  const { maxResponseBytes, strictUtf8, signal } = options;
  // Truncation belongs to the explicit detailed overload, even with wider structurally typed options.
  const readOptions = details ? input : {
    ...(maxResponseBytes === undefined ? {} : { maxResponseBytes }),
    ...(strictUtf8 === undefined ? {} : { strictUtf8 }),
    ...(signal === undefined ? {} : { signal }),
  };
  validateTextReadOptions({ maxResponseBytes: readOptions.maxResponseBytes, requireCap: details });
  if (!details && readOptions.maxResponseBytes === undefined && !readOptions.strictUtf8 && !readOptions.signal) return input.response.text();
  const result = await consumeResponseText({ response: input.response, awaitCancel: !details && !readOptions.signal }, readOptions);
  return details ? result : result.text;
}

/** Owns reader cleanup for every caller; legacy failure cleanup keeps its awaited behavior.
 * Signal-driven callers skip that wait: a body that ignores its signal may never settle cancel. */
async function consumeResponseText(
  { response, awaitCancel }: { response: Response; awaitCancel: boolean },
  options: StreamTextReadOptions = {},
): Promise<TextReadDetails> {
  options.signal?.throwIfAborted();
  if (response.body === null) return { text: "", byteLength: 0, truncated: false };
  const reader = response.body.getReader();
  let failed = true;
  try {
    const result = await decodeResponseStream({ reader }, options);
    if (result.truncated) void cancelResponseReader({ reader });
    failed = false;
    return result;
  } catch (error) {
    const cancellation = cancelResponseReader({ reader, reason: error });
    if (awaitCancel) await cancellation;
    throw error;
  } finally {
    try { reader.releaseLock(); } catch (error) { if (!failed) throw error; }
  }
}

/** Observe synchronous/asynchronous cancellation failure without masking the consumption outcome. */
function cancelResponseReader(
  { reader, reason }: { reader: ReadableStreamDefaultReader<Uint8Array>; reason?: unknown },
): Promise<void> {
  /* Preserve the consumption error. */
  return orFallback({ work: () => reader.cancel(reason), fallback: undefined, step: "Cancel response reader" });
}

/** Reject invalid caps before consumption, including for empty responses. */
function validateTextReadOptions(
  { maxResponseBytes, requireCap = false }: { maxResponseBytes: number | undefined; requireCap?: boolean },
): void {
  if (maxResponseBytes === undefined && !requireCap) return;
  if (typeof maxResponseBytes !== "number" || !Number.isSafeInteger(maxResponseBytes) || maxResponseBytes < 0) {
    throw new RangeError("maxResponseBytes must be a nonnegative safe integer");
  }
}

/** Byte counting precedes decoding; final flush detects truncated UTF-8 in strict mode.
 * Retains only the allowed prefix, independently of upstream chunk size or headers. */
async function decodeResponseStream(
  { reader }: { reader: ReadableStreamDefaultReader<Uint8Array> },
  { maxResponseBytes = Infinity, strictUtf8 = false, onLimit = "reject", signal }: StreamTextReadOptions = {},
): Promise<TextReadDetails> {
  const decoder = new TextDecoder("utf-8", { fatal: strictUtf8 });
  let total = 0;
  let text = "";
  for (;;) {
    const { done, value } = await readResponseChunk({ reader, signal });
    if (done) break;
    const remaining = maxResponseBytes - total;
    if (value.byteLength > remaining) {
      if (onLimit === "reject") throw new ResponseLimitExceededError({ limitBytes: maxResponseBytes });
      text += decoder.decode(value.subarray(0, remaining), { stream: true });
      return { text: text + decoder.decode(), byteLength: maxResponseBytes, truncated: true };
    }
    total += value.byteLength;
    text += decoder.decode(value, { stream: true });
  }
  return { text: text + decoder.decode(), byteLength: total, truncated: false };
}

/** Race one read against cancellation, removing the listener on every outcome.
 * Per-read listeners avoid accumulating pending race handlers over a long response. */
async function readResponseChunk(
  { reader, signal }: { reader: ReadableStreamDefaultReader<Uint8Array>; signal: AbortSignal | undefined },
): ReturnType<ReadableStreamDefaultReader<Uint8Array>["read"]> {
  if (!signal) return reader.read();
  signal.throwIfAborted();
  let abort: () => void = () => {};
  try {
    return await Promise.race([
      new Promise<never>((_resolve, reject) => {
        abort = () => reject(signal.reason);
        signal.addEventListener("abort", abort, { once: true });
        if (signal.aborted) abort();
      }),
      Promise.resolve().then(() => { signal.throwIfAborted(); return reader.read(); }),
    ]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

