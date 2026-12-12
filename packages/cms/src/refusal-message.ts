import { callerSafeErrorMessage } from "@jini-ai/core/model-facing-tool-errors";
import { httpFallbackCopy } from "@jini-ai/core/contracts/server";

/**
 * Only after the host's classifier has recognized a caller-safe refusal. Some hosts
 * match literal strings, others return typed records. Never coerce an arbitrary
 * thrown object or invoke a message getter to construct a response.
 */
export function hostRefusalMessage({ refusal }: { refusal: unknown }, { fallback }: { fallback?: string } = {}): string {
  const message = typeof refusal === "string" ? refusal : Object.getOwnPropertyDescriptor(refusal ?? {}, "message")?.value;
  if (typeof message === "string" && message.trim()) return message;
  return fallback ?? httpFallbackCopy({ method: "POST" }).message;
}

/** Keep each route's class check and the core disclosure rule tied to the same error type. */
export function refusalMessage<T extends Error>(
  { err, type }: { err: T; type: abstract new (...args: never[]) => T },
  _optional: Record<string, never> = {},
): string {
  return callerSafeErrorMessage({ err, rules: [{ error: type }], fallback: "Request refused." });
}
