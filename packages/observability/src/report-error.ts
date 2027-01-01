import { randomBytes } from 'node:crypto';
import { channel } from 'node:diagnostics_channel';
import { requestIncidentChannel, requestIncidents } from '@jini-ai/core/errors/request-incidents';
import { mintToolErrorId } from '@jini-ai/core/errors/error-id';
import { AsyncLocalStorage } from "node:async_hooks";

import type { ObservabilityPort } from "@jini-ai/core/contracts/observability";
import { redactSecrets } from "@jini-ai/core/redaction";
import { redactOperationAttributes } from "./otel.js";
import { redactedError, type ErrorRedactionOptions } from "./redacted-error.js";

/**
 * @file The shared way a host hands an error to `ObservabilityPort.reportError` (provider wave 2,
 * 2026-10-25): request 5xx, process guards, assistant failures and `trackAsyncOperation` all come
 * through here, so each failure reaches the error tracker ONCE and already redacted.
 *
 * Once: an error object is reported at most once per port in an occurrence (a publish failure reported by its
 * operation and then surfacing as the request's 500 is one incident, not two), and a request whose
 * work already reported something is not reported again as a bare 5xx (`runWithErrorReportScope`).
 * Redacted: name, message, stack and linked error evidence go through Jini's `redactSecrets` before the port sees them; the port's
 * adapters redact again, which is idempotent. Attributes are fixed labels and ids only — callers
 * never pass request bodies, headers, cookies, query strings or user text.
 */

type Attributes = Readonly<Record<string, string | number>>;

/** Per-request state: did anything inside this request report an error yet? */
export interface ErrorReportScope { reported: boolean; errors?: WeakMap<ObservabilityPort, WeakSet<object>> }

const incidentScope = new AsyncLocalStorage<WeakMap<object, string>>();
channel(requestIncidentChannel).bindStore(incidentScope);
const requestScope = new AsyncLocalStorage<ErrorReportScope>();

/**
 * Runs `work` (normally Express's `next`) with `scope` as the current request's report scope, so a
 * report from anywhere inside it marks the request as reported.
 * @complexity O(1) around `work`.
 */
export function runWithErrorReportScope<T>({ scope, work }: { scope: ErrorReportScope; work: () => T }, { reuseCurrent = false }: { reuseCurrent?: boolean } = {}): T {
  return requestScope.run(reuseCurrent ? requestScope.getStore() ?? scope : scope, work);
}

export { redactedError } from "./redacted-error.js";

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
  incidentId?: string;
  attributes?: Attributes;
  exactSecrets?: ErrorRedactionOptions["exactSecrets"];
  level?: 'warning' | 'error';
}

function reportKey({ error }: { error: unknown }): object | undefined {
  return (typeof error === 'object' && error !== null) || typeof error === 'function' ? error : undefined;
}

function reportContext(operation: string, { attributes, exactSecrets, level, incidentId }: ErrorReportOptions) {
  const safeAttributes = attributes === undefined ? undefined : redactOperationAttributes({ attributes }, { exactSecrets: exactSecrets ?? [] });
  return {
    ...(incidentId && { incidentId }),
    operation: redactSecrets({ input: operation }, { exactSecrets: exactSecrets ?? [] }),
    ...(exactSecrets === undefined ? {} : { exactSecrets }),
    ...(safeAttributes === undefined ? {} : { attributes: safeAttributes }),
    ...(level === undefined ? {} : { level }),
  };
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
    const result = observability.reportError({
      error: redactedError({ error }, { exactSecrets: optional.exactSecrets }),
      context: reportContext(operation, optional),
    });
    if (result === undefined || typeof result === 'boolean') return accepted(result);
    void Promise.resolve(result).then(accepted, release);
    return false;
  } catch { return release(); }
}

function requestReceipt(key: object | undefined) {
  const receipts = requestIncidents(incidentScope);
  if (!receipts || !key) return undefined;
  const incidentId = mintToolErrorId({ randomHex: ({ bytes }) => randomBytes(bytes).toString('hex') });
  return { incidentId, accept: () => receipts.set(key, incidentId) };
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
  const receipt = requestReceipt(key);
  const release = (): false => {
    if (key !== undefined) errors?.delete(key);
    return false;
  };
  const accepted = (result: boolean | void): boolean => {
    if (result === false) return release();
    receipt?.accept();
    if (scope) scope.reported = true;
    return true;
  };
  return deliverErrorReport({ observability, error, operation, accepted, release }, receipt ? { ...optional, incidentId: receipt.incidentId } : optional);
}
