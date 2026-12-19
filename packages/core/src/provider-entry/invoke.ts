import { orFallbackSync, readTrackerValue, settleTracker } from '../errors/idioms.js';
import {
  ProviderRegistryError, providerRejected, providerUnknown, type ProviderDefinition, type ProviderResult,
} from '../provider-registry.js';
import { ToolInputError } from '../tool-input-errors.js';
import { abortable, ProviderRejection, type ProviderEntry, type ProviderLoadOptions } from './entry.js';

export interface ProviderSpan {
  readonly contract: string;
  readonly providerId: string;
  readonly operation: string;
  readonly durationMs: number;
  readonly correlationId: string;
}

export interface ProviderHooks extends ProviderLoadOptions {
  readonly correlationId?: string;
  readonly now?: () => number;
  onStart?(span: ProviderSpan): void;
  onEnd?(span: ProviderSpan): void;
  onError?(span: ProviderSpan): void;
}

function classify(error: unknown): ProviderResult<never> {
  if (error instanceof ProviderRejection) return providerRejected({ code: error.code, message: error.message });
  if (error instanceof ProviderRegistryError) {
    return providerRejected({ code: 'not_configured', message: 'Invalid provider configuration.' });
  }
  if (error instanceof ToolInputError) {
    return providerRejected({ code: 'invalid_request', message: 'Invalid provider input.' });
  }
  return indeterminate();
}

function indeterminate(): ProviderResult<never> {
  return providerUnknown({ code: 'unexpected_response', message: 'Provider outcome unknown. Reconcile before retrying.' });
}

function invocationFailure(error: unknown, signal: AbortSignal | undefined, dispatched: boolean): ProviderResult<never> {
  if (signal?.aborted) {
    return dispatched ? indeterminate() : providerRejected({ code: 'invalid_request', message: 'Cancelled before dispatch.' });
  }
  // Even a hostile thrown proxy can throw during instanceof.
  return orFallbackSync({ work: () => classify(error), fallback: indeterminate(), step: 'provider.classify' });
}

// Sortable local trace label for hosts without a parent trace. Never a credential or an idempotency key.
function localTraceId(started: number): string {
  const hex = (value: number) => Math.floor(value).toString(16).padStart(12, '0');
  const suffix = () => hex(Math.random() * 2 ** 48);
  return hex(started) + suffix() + suffix();
}

/** Invoke exactly once. A cancellation after dispatch cannot prove that a write did not land. */
export async function invokeProvider<Port, Value>(
  entry: ProviderDefinition<ProviderEntry<Port>>,
  operation: string,
  fn: (port: Port, options: ProviderLoadOptions) => ProviderResult<Value> | Promise<ProviderResult<Value>>,
  hooks: ProviderHooks = {},
): Promise<ProviderResult<Value>> {
  const now = () => readTrackerValue({ read: () => hooks.now?.() }) ?? Date.now();
  const started = now();
  const { signal } = hooks;
  const options = signal ? { signal } : {};
  const contract = readTrackerValue({ read: () => entry.provider.contract });
  if (typeof contract !== 'string') {
    return providerRejected({ code: 'not_configured', message: 'Invalid provider configuration.' });
  }
  const start = Object.freeze({
    contract, providerId: entry.id, operation, durationMs: 0,
    correlationId: hooks.correlationId ?? localTraceId(started),
  });
  settleTracker({ end: () => hooks.onStart?.(start) });
  let dispatched = false;
  let result: ProviderResult<Value>;
  try {
    result = await abortable(signal, async () => {
      const port = await entry.provider.load(options);
      signal?.throwIfAborted();
      dispatched = true;
      return fn(port, options);
    });
  } catch (error) {
    result = invocationFailure(error, signal, dispatched);
  }
  // Third-party ports can return malformed values or throw from a status getter.
  const status = readTrackerValue({ read: () => result.status });
  if (status !== 'ok' && status !== 'rejected' && status !== 'unknown') result = indeterminate();
  const end = Object.freeze({ ...start, durationMs: Math.max(0, now() - started) });
  if (status !== 'ok') settleTracker({ end: () => hooks.onError?.(end) });
  settleTracker({ end: () => hooks.onEnd?.(end) });
  return result;
}
