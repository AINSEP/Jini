import type { ObservabilityPort } from '@jini-ai/core/contracts/observability';
import { readTrackerValue, runInTracker, settleTracker, startTrackedLifecycle } from '@jini-ai/core/errors/idioms';
import { formatTraceparent, type TraceIdsLike } from './trace-context.js';

/** The slice of the host observability port this wrapper reads. */
export type TracedObservabilityPort = Pick<ObservabilityPort, 'trackOutboundCall' | 'activeTraceparent'>;

export interface CreateTracedFetchOptions {
  readonly observability: TracedObservabilityPort;
  /** Defaults to the global `fetch`, read per call. */
  readonly fetch?: typeof globalThis.fetch | undefined;
  /** Mints ids only when no trace context is active; injectable so this module imports no crypto. */
  readonly createIds?: ((required: Record<string, never>) => TraceIdsLike) | undefined;
}

function defaultCreateIds(_required: Record<string, never>): TraceIdsLike {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(24));
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  return { traceId: hex.slice(0, 32), spanId: hex.slice(32) };
}

/** A Request supplies defaults for the method and headers as well as its URL. */
function resolveFetchInput({ input }: { input: Parameters<typeof fetch>[0] }, _optional = {}) {
  const request = typeof input === 'object' && 'url' in input ? input : undefined;
  if (typeof input === 'string') return { request, url: input };
  return { request, url: 'url' in input ? input.url : input.href };
}

/**
 * Adds W3C trace context to the effective request headers. An explicit
 * traceparent takes precedence. Records the response status or transport error.
 */
export function createTracedFetch(
  { observability, fetch: baseFetch, createIds = defaultCreateIds }: CreateTracedFetchOptions,
  _optional: Record<string, never> = {},
): typeof fetch {
  return async (input, init = {}) => {
    const { request, url } = resolveFetchInput({ input });
    const method = init.method ?? request?.method ?? 'GET';
    const headers = new Headers(init.headers ?? request?.headers);
    const tracker = startTrackedLifecycle({ start: () => observability.trackOutboundCall({ method, url }) }, { requireScope: true });
    const work = () => {
      if (!headers.has('traceparent')) {
        const traceparent = readTrackerValue({ read: () => observability.activeTraceparent?.() })
          ?? readTrackerValue({ read: () => formatTraceparent({ ids: createIds({}) }) });
        if (traceparent !== undefined) headers.set('traceparent', traceparent);
      }
      return (baseFetch ?? globalThis.fetch)(input, { ...init, headers });
    };
    let response: Response;
    try {
      response = await runInTracker({ tracker, work });
    } catch (error) {
      settleTracker({ end: () => tracker?.end({ error }) });
      throw error;
    }
    settleTracker({ end: () => tracker?.end({ statusCode: response.status }) });
    return response;
  };
}
