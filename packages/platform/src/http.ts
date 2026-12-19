/**
 * @module http
 *
 * HTTP readiness polling. Waits for a URL to return an OK response, used to
 * gate on a spawned service becoming reachable.
 */
import { failureError, fromHttpResponse, fromThrown, type FailureRecord } from "@jini-ai/core/redaction";
import { setTimeout as sleep } from "node:timers/promises";
import { fetchTextWithTimeout, fetchWithTimeout } from "./fetch-with-timeout.js";

export type HttpWaitOptions = {
  timeoutMs?: number;
  /** Optional transport policy (for example, a pinned loopback TLS probe). False retries; throwing
   * records the diagnostic and retries. Each call receives the remaining overall time budget.
   */
  probe?: ((required: { url: string; timeoutMs: number }) => Promise<boolean>) | undefined;
};

/** Use the injected transport policy or the existing bounded fetch, retaining HTTP diagnostics.
 * @returns Whether this attempt is ready. @complexity One network request, bounded by timeoutMs.
 */
async function requestHttpOk({ url, timeoutMs }: { url: string; timeoutMs: number }, { probe }: Pick<HttpWaitOptions, "probe"> = {}): Promise<boolean> {
  if (probe) return probe({ url, timeoutMs });
  const response = await fetchWithTimeout({ url, timeoutMs }, { init: { cache: "no-store" } });
  if (!response.ok) throw failureError({ failure: await fromHttpResponse({ response }), message: `HTTP ${response.status} from ${url}` });
  return true;
}

/**
 * Poll a URL until it returns an OK (2xx) response or the timeout elapses,
 * retrying on both non-OK statuses and fetch errors.
 *
 * @param url - The URL to poll.
 * @param options - `timeoutMs` maximum wait in milliseconds (default 20000).
 * @returns `true` once an OK response is received.
 * @throws When the timeout elapses without an OK response (message includes the last error).
 */
export async function waitForHttpOk({ url }: { url: string }, { timeoutMs = 20000, probe }: HttpWaitOptions = {}): Promise<true> {
  return pollHttpReadiness({ url, timeoutMs, attempt: async input => (await requestHttpOk(input, { probe })) ? true : false });
}

/**
 * Poll a fixed URL and return the first successful body accepted by the caller.
 * A response with no matching target, an HTTP error, or a failed body read is retried.
 * Bodies are bounded in bytes and read inside the remaining readiness deadline.
 */
export function waitForHttpText(
  { url, accepts }: { url: string; accepts(required: { text: string }): boolean },
  { timeoutMs = 20000, maxResponseBytes }: { timeoutMs?: number; maxResponseBytes: number },
): Promise<string> {
  return pollHttpReadiness({ url, timeoutMs, attempt: async input => {
    // Discovery is tied to the supplied endpoint. A redirect cannot establish its readiness.
    const { response, text } = await fetchTextWithTimeout(
      { ...input, init: { cache: "no-store", redirect: "error" } }, { maxResponseBytes },
    );
    if (!response.ok) throw new Error(`HTTP ${response.status} from ${url}`);
    return accepts({ text }) ? text : false;
  } });
}

async function pollHttpReadiness<T extends true | string>(
  { url, timeoutMs, attempt }: {
    url: string;
    timeoutMs: number;
    attempt(required: { url: string; timeoutMs: number }): Promise<T | false>;
  },
): Promise<T> {
  const startedAt = Date.now();
  let lastError: FailureRecord | undefined;
  while (Date.now() - startedAt < timeoutMs) {
    try {
      // Each attempt gets its own bounded timeout — capped at what's left of the OVERALL
      // `timeoutMs`, floored at 1ms so a caller who deliberately passes `timeoutMs: 0` still gets a
      // schedulable (if immediately-expiring) signal rather than `AbortSignal.timeout(0)`'s
      // undefined-ish edge behavior. Without this, a single stalled attempt could hang past the
      // `timeoutMs` this function promises to the caller: the outer `while` can only re-check the
      // clock once `await fetch(...)` itself returns, so an unbounded fetch call defeats the loop's
      // own deadline exactly like Finding 2 of the 2026-08-16 audit describes.
      const remaining = timeoutMs - (Date.now() - startedAt);
      const result = await attempt({ url, timeoutMs: Math.max(1, remaining) });
      // Empty text can be a valid response when the caller explicitly accepts it.
      if (result !== false) return result;
      lastError = fromThrown({ error: `Readiness probe refused ${url}` }, { code: "PROBE_REFUSED" });
    } catch (error) {
      lastError = fromThrown({ error }, { code: "PROBE_FAILED" });
    }
    await sleep(150);
  }
  const failure = lastError ?? { code: "PROBE_TIMEOUT" };
  const status = failure.status ? ` (HTTP ${failure.status})` : "";
  throw failureError({ failure, message: `timed out waiting for ${url}${status}` });
}
