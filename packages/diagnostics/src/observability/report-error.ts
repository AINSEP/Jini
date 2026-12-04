import { AsyncLocalStorage } from "node:async_hooks";

import { redactSecrets, type SecretRedactionPattern } from "@jini-ai/core";
import type { ObservabilityPort } from "@jini-ai/core/contracts/observability";
import { redactOperationAttributes } from "./otel.js";

/**
 * @file The shared way a host hands an error to `ObservabilityPort.reportError` (provider wave 2,
 * 2026-10-25): request 5xx, process guards, assistant failures and `trackAsyncOperation` all come
 * through here, so each failure reaches the error tracker ONCE and already redacted.
 *
 * Once: an error object is reported at most once per port in an occurrence (a publish failure reported by its
 * operation and then surfacing as the request's 500 is one incident, not two), and a request whose
 * work already reported something is not reported again as a bare 5xx (`runWithErrorReportScope`).
 * Redacted: message and stack go through Jini's `redactSecrets` before the port sees them; the port's
 * adapters redact again, which is idempotent. Attributes are fixed labels and ids only — callers
 * never pass request bodies, headers, cookies, query strings or user text.
 */

type Attributes = Readonly<Record<string, string | number>>;

/** Per-request state: did anything inside this request report an error yet? */
export interface ErrorReportScope { reported: boolean; errors?: WeakMap<ObservabilityPort, WeakSet<object>> }

const requestScope = new AsyncLocalStorage<ErrorReportScope>();

/**
 * Runs `work` (normally Express's `next`) with `scope` as the current request's report scope, so a
 * report from anywhere inside it marks the request as reported.
 * @complexity O(1) around `work`.
 */
export function runWithErrorReportScope<T>({ scope, work }: { scope: ErrorReportScope; work: () => T }, { reuseCurrent = false }: { reuseCurrent?: boolean } = {}): T {
  return requestScope.run(reuseCurrent ? requestScope.getStore() ?? scope : scope, work);
}

type ExactSecrets = readonly string[] | undefined;
type ExtraPatterns = readonly SecretRedactionPattern[] | undefined;
interface RedactOptions { exactSecrets?: ExactSecrets; extraPatterns?: ExtraPatterns }
const redact = (text: string, { exactSecrets, extraPatterns }: RedactOptions): string =>
  redactSecrets({ input: text }, { ...(exactSecrets ? { exactSecrets } : {}), ...(extraPatterns ? { extraPatterns } : {}) });

/**
 * A copy of `error` with its message and stack redacted, or the original when nothing needed
 * redacting (so identity survives for callers that compare). Non-Error throws become an Error.
 * `exactSecrets` (e.g. the credential a failing call used) are blanked even without a known shape;
 * `extraPatterns` are host-owned credential shapes (a product's own key format) Jini cannot know.
 * @complexity O(n) in message + stack length.
 */
export function redactedError({ error }: { error: unknown }, options: RedactOptions = {}): Error {
  if (!(error instanceof Error)) return new Error(redact(typeof error === "string" ? error : `non-Error thrown: ${typeof error}`, options));
  const message = redact(error.message, options);
  const stack = error.stack === undefined ? undefined : redact(error.stack, options);
  if (message === error.message && stack === error.stack) return error;
  const copy = new Error(message);
  copy.name = error.name;
  if (stack === undefined) delete copy.stack;
  else copy.stack = stack;
  return copy;
}

/** Pending and accepted admissions share the same slot; only a settled refusal frees it. */
function errorsFor({ scope, observability }: { scope: ErrorReportScope | undefined; observability: ObservabilityPort }): WeakSet<object> | undefined {
  if (!scope) return undefined;
  scope.errors ??= new WeakMap();
  const existing = scope.errors.get(observability);
  if (existing) return existing;
  const errors = new WeakSet<object>();
  scope.errors.set(observability, errors);
  return errors;
}

interface ErrorReportOptions {
  attributes?: Attributes;
  exactSecrets?: ExactSecrets;
  level?: 'warning' | 'error';
}

function reportKey({ error }: { error: unknown }): object | undefined {
  return (typeof error === 'object' && error !== null) || typeof error === 'function' ? error : undefined;
}

function deliverErrorReport(
  { observability, error, operation, accepted, release }: {
    observability: ObservabilityPort;
    error: unknown;
    operation: string;
    accepted: (result: boolean | void) => boolean;
    release: () => false;
  },
  optional: ErrorReportOptions = {},
): boolean {
  try {
    const attributes = optional.attributes === undefined ? undefined : redactOperationAttributes(
      { attributes: optional.attributes }, { exactSecrets: optional.exactSecrets ?? [] },
    );
    const result = observability.reportError({
      error: redactedError({ error }, { exactSecrets: optional.exactSecrets }),
      context: {
        operation,
        ...(attributes === undefined ? {} : { attributes }),
        ...(optional.level ? { level: optional.level } : {}),
      },
    });
    if (result === undefined || typeof result === 'boolean') return accepted(result);
    void Promise.resolve(result).then(accepted, release);
    return false;
  } catch { return release(); }
}

/**
 * Reports once per port and occurrence, after redaction. Without a request/trace scope each call
 * is an independent occurrence. Failed/noop delivery leaves both dedup and bare-5xx fallback open.
 * @returns Synchronous local admission; pending async admission returns false and marks on success.
 * @complexity O(n) in the error's message + stack length; scope state is weakly held.
 */
export function reportErrorOnce(
  required: { observability: ObservabilityPort | undefined; error: unknown; operation: string },
  optional: ErrorReportOptions = {},
): boolean {
  const { observability, error, operation } = required;
  const scope = requestScope.getStore();
  if (!observability) return false;
  const key = reportKey({ error });
  const errors = key === undefined ? undefined : errorsFor({ scope, observability });
  if (key !== undefined && errors?.has(key)) return false;
  if (key !== undefined) errors?.add(key);
  const release = (): false => {
    if (key !== undefined) errors?.delete(key);
    return false;
  };
  const accepted = (result: boolean | void): boolean => {
    if (result === false) return release();
    if (scope) scope.reported = true;
    return true;
  };
  return deliverErrorReport({ observability, error, operation, accepted, release }, optional);
}
