import { httpFallbackCopy } from "@jini-ai/core/contracts/server";

const NOT_FOUND = "The requested resource was not found.";

/**
 * Only after the host's classifier has recognized a caller-safe refusal. Some hosts
 * match literal strings, others return typed records. Never coerce an arbitrary
 * thrown object or invoke a message getter to construct a response.
 */
export function hostRefusalMessage({ refusal }: { refusal: unknown }, { fallback, method = "POST" }: { fallback?: string; method?: "GET" | "POST" } = {}): string {
  // GET callers classify missing resources. A literal lookup key is not a public explanation.
  if (method === "GET" && !(refusal instanceof Error)) return fallback ?? NOT_FOUND;
  const message = typeof refusal === "string" ? refusal : Object.getOwnPropertyDescriptor(refusal ?? {}, "message")?.value;
  if (typeof message === "string" && message.trim()) return message;
  return fallback ?? (method === "GET" ? NOT_FOUND : httpFallbackCopy({ method }).message);
}

/** Keep each route's class check and the core disclosure rule tied to the same error type. */
export function refusalMessage<T extends Error>(
  { err }: { err: T; type: abstract new (...args: never[]) => T },
  _optional: Record<string, never> = {},
): string {
  // Every route has already matched err instanceof type (including the migration ladder).
  // The constructor ties the class to the narrowed value, so a second match has no fallback case.
  return err.message;
}
