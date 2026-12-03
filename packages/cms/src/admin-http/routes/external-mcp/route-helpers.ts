import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import { classifyExternalMcpOAuthError } from "./oauth-error.js";
import type { RateLimitResult } from '@jini-ai/core/contracts/server';

/**
 * Maps a caught error onto an HTTP response.
 *
 * Provider response bodies never reach the caller — `OAuthError.message` is built from a closed
 * vocabulary, and `operatorAction` is the host's own copy. The `retryable` flag is forwarded so an admin
 * client can tell "wait and poll again" from "this is over", without re-deriving that rule.
 *
 * @complexity O(1).
 */
export function externalMcpErrorStatus({ error, deps }: { error: unknown; deps: {
  apiConnection: abstract new (...args: never[]) => Error & { code: string };
  validation: abstract new (...args: never[]) => Error & { field: string };
  reauth: abstract new (...args: never[]) => Error & { code: string; settingsLink: string };
  secretStoreUnconfigured: abstract new (...args: never[]) => Error;
  oauth: abstract new (...args: never[]) => Error & { code: string; retryable: boolean; operatorAction: string; retryAfterSeconds?: number | undefined };
} }, { reporter }: { reporter?: Pick<ErrorReporter, "record"> | undefined } = {}): { status: number; body: unknown } | undefined {
  return classifyExternalMcpOAuthError({ error, deps: {
    isApiConnectionError: (candidate): candidate is { err: InstanceType<typeof deps.apiConnection> } => candidate.err instanceof deps.apiConnection,
    isValidationError: (candidate): candidate is { err: InstanceType<typeof deps.validation> } => candidate.err instanceof deps.validation,
    isReauthRequiredError: (candidate): candidate is { err: InstanceType<typeof deps.reauth> } => candidate.err instanceof deps.reauth,
    isSecretStoreUnconfiguredError: (candidate): candidate is { err: InstanceType<typeof deps.secretStoreUnconfigured> } => candidate.err instanceof deps.secretStoreUnconfigured,
    isOAuthError: (candidate): candidate is { err: InstanceType<typeof deps.oauth> } => candidate.err instanceof deps.oauth,
  } }, { reporter });
}

export async function runWithExternalMcpRateLimit({ deps, run }: {
  deps: {
    check: () => Promise<RateLimitResult>;
    retryAfter: (value: string) => void;
    json: (body: unknown, status: number) => void;
    message: string;
  };
  run: () => Promise<void>;
}, _optional = {}): Promise<void> {
  if (!(await withinRateLimit({ deps }))) return;
  await run();
}

/** Answers the shared limiter check, writing the 429 itself. `Retry-After` is set so a client can
 *  back off correctly instead of hammering. */
export async function withinRateLimit({ deps }: { deps: {
  check: () => Promise<RateLimitResult>;
  retryAfter: (value: string) => void;
  json: (body: unknown, status: number) => void;
  message: string;
} }, _optional = {}): Promise<boolean> {
  const result = await deps.check();
  if (result.allowed) return true;
  deps.retryAfter(String(result.retryAfterSeconds));
  deps.json({
    error: deps.message,
    code: "RATE_LIMIT_EXCEEDED",
    details: { retryAfterSeconds: result.retryAfterSeconds },
  }, 429);
  return false;
}
