import { createConsoleLogger } from '@jini-ai/core/primitives';
/**
 * @module providers/provider-request
 *
 * The one place the connection test and model discovery choose their HTTP transport. By default a
 * request goes through `pinnedFetch`, which dials the address `validateBaseUrlResolved` already
 * checked. A host that supplies its own `fetchFn` or dispatcher keeps that choice.
 */

import { orFallback } from '@jini-ai/core/errors/idioms';
import type { Dispatcher } from 'undici-types';
import type { DnsLookupAddress, PinnedFetchResponse } from '@jini-ai/core/contracts/agents';
import { pinnedFetch } from './connection-guard.js';

export type ProviderHttpResponse = Pick<PinnedFetchResponse, 'ok' | 'status' | 'text'>;

interface ProviderRequest {
  readonly url: string;
  readonly init: { method: 'GET' | 'POST'; headers: Record<string, string>; body?: string; signal: AbortSignal };
  readonly pinnedAddress: DnsLookupAddress | undefined;
}

export type ProviderTimingHook = (event: {
  operation: 'listProviderModels' | 'testProviderConnection';
  durationMs: number;
  status?: number;
}) => void;

interface ProviderTransportChoice {
  onTiming?: ProviderTimingHook | undefined;
  fetchFn?: typeof fetch | undefined;
  requestInit?: { dispatcher?: Dispatcher | undefined } | undefined;
}

export async function providerRequest(request: ProviderRequest, options: ProviderTransportChoice = {}): Promise<ProviderHttpResponse> {
  const { onTiming } = options;
  if (!onTiming) return send(request, options);
  const operation = request.init.method === 'GET' ? 'listProviderModels' : 'testProviderConnection';
  const start = performance.now();
  let status: number | undefined;
  try {
    const response = await send(request, options);
    status = response.status;
    return response;
  } finally {
    const durationMs = performance.now() - start;
    void orFallback({
      work: () => onTiming({ operation, durationMs, ...(status === undefined ? {} : { status }) }),
      fallback: undefined, step: 'Report provider request timing',
    }, { observe: ({ error, step }) => createConsoleLogger({ prefix: '' }).warn({ message: step }, { error }) });
  }
}

async function send(
  { url, init, pinnedAddress }: ProviderRequest,
  { fetchFn, requestInit }: ProviderTransportChoice = {},
): Promise<ProviderHttpResponse> {
  const { dispatcher, ...hostInit } = requestInit ?? {};
  if (fetchFn === undefined && dispatcher === undefined) return pinnedRequest({ url, init, pinnedAddress });
  return (fetchFn ?? fetch)(url, {
    ...hostInit,
    // Undici accepts an absent dispatcher, but rejects explicit undefined in its fetch type.
    ...(dispatcher === undefined ? {} : { dispatcher }),
    ...init,
    redirect: 'error',
  });
}

async function pinnedRequest({ url, init, pinnedAddress }: ProviderRequest): Promise<ProviderHttpResponse> {
  const rethrow = (err: unknown): never => {
    throw fetchShapedError({ err, signal: init.signal });
  };
  const response = await pinnedFetch({
    url,
    init: { ...init, body: init.body ?? '', redirect: 'error' },
    pinnedAddress,
  }).catch(rethrow);
  return { ok: response.ok, status: response.status, text: () => response.text().catch(rethrow) };
}

/**
 * `providerNetworkErrorKind` reads errors the way `fetch` shapes them: an abort is named
 * `AbortError`, and a socket or DNS code sits on `cause`. `node:http` does neither.
 */
function fetchShapedError({ err, signal }: { err: unknown; signal: AbortSignal }): unknown {
  if (signal.aborted) return new DOMException('The operation was aborted', 'AbortError');
  const { code, message } = err as { code?: unknown; message?: string };
  return typeof code === 'string' ? new Error(message || code, { cause: err }) : err;
}
