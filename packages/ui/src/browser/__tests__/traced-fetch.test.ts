import { describe, expect, it, vi } from 'vitest';
import type { ObservabilityPort, OutboundCallTrackingOutcome } from '@jini-ai/core/contracts/observability';
import { createTracedFetch, formatTraceparent, parseTraceparent } from '../index.js';

const ids = { traceId: '0af7651916cd43dd8448eb211c80319c', spanId: 'b7ad6b7169203331' };
const sampledParent = `00-${ids.traceId}-${ids.spanId}-01`;
const unsampledParent = `00-${ids.traceId}-${ids.spanId}-00`;

function recordingTracker(_required: Record<string, never>) {
  const end = vi.fn<(outcome: OutboundCallTrackingOutcome) => void>();
  const trackOutboundCall = vi.fn<ObservabilityPort['trackOutboundCall']>(() => ({
    run: work => work(),
    end,
  }));
  return { trackOutboundCall, end };
}

describe('trace-context', () => {
  it('formats a W3C traceparent and reads it back', () => {
    const value = formatTraceparent({ ids });
    expect(value).toBe(sampledParent);
    expect(formatTraceparent({ ids, sampled: false })).toBe(unsampledParent);
    expect(parseTraceparent({ value: sampledParent })).toEqual(ids);
    expect(parseTraceparent({ value: unsampledParent })).toEqual(ids);
  });

  it('refuses malformed, all-zero and foreign-version ids', () => {
    expect(formatTraceparent({ ids: { traceId: 'x', spanId: ids.spanId } })).toBeUndefined();
    expect(formatTraceparent({ ids: { traceId: ids.traceId, spanId: 'x' } })).toBeUndefined();
    expect(formatTraceparent({ ids: { traceId: '0'.repeat(32), spanId: ids.spanId } })).toBeUndefined();
    expect(formatTraceparent({ ids: { traceId: ids.traceId, spanId: '0'.repeat(16) } })).toBeUndefined();
    expect(parseTraceparent({ value: `01-${ids.traceId}-${ids.spanId}-01` })).toBeUndefined();
    expect(parseTraceparent({ value: `${sampledParent}-extra` })).toBeUndefined();
    expect(parseTraceparent({ value: `00-${'0'.repeat(32)}-${ids.spanId}-01` })).toBeUndefined();
    expect(parseTraceparent({ value: `00-${ids.traceId}-${'0'.repeat(16)}-01` })).toBeUndefined();
  });
});

describe('createTracedFetch', () => {
  it('adds traceparent, keeps caller headers, and ends one span', async () => {
    const { trackOutboundCall, end } = recordingTracker({});
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response('ok', { status: 201 }));
    const traced = createTracedFetch({
      observability: { trackOutboundCall },
      fetch,
      createIds: () => ids,
    });
    const response = await traced('https://example.test/x', { headers: { 'x-request': '1' } });
    expect(response.status).toBe(201);
    const headers = new Headers(fetch.mock.calls[0]?.[1]?.headers);
    expect(headers.get('traceparent')).toBe(sampledParent);
    expect(headers.get('x-request')).toBe('1');
    expect(trackOutboundCall).toHaveBeenCalledExactlyOnceWith({ method: 'GET', url: 'https://example.test/x' });
    expect(end).toHaveBeenCalledExactlyOnceWith({ statusCode: 201 });
  });

  it('preserves a Request’s headers and traceparent and respects explicit fetch init', async () => {
    const { trackOutboundCall } = recordingTracker({});
    const activeTraceparent = vi.fn(() => sampledParent);
    const createIds = vi.fn(() => ids);
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response());
    const traced = createTracedFetch({ observability: { trackOutboundCall, activeTraceparent }, createIds, fetch });
    const request = new Request('https://example.test/x', {
      method: 'POST', headers: { authorization: 'Bearer fixture', traceparent: unsampledParent },
    });
    await traced(request);
    const inherited = new Headers(fetch.mock.calls[0]?.[1]?.headers);
    expect(inherited.get('traceparent')).toBe(unsampledParent);
    expect(inherited.get('authorization')).toBe('Bearer fixture');
    expect(activeTraceparent).not.toHaveBeenCalled();
    expect(trackOutboundCall).toHaveBeenLastCalledWith({ method: 'POST', url: request.url });

    await traced(request, { method: 'PATCH', headers: { 'x-override': '1' } });
    const overridden = new Headers(fetch.mock.calls[1]?.[1]?.headers);
    expect(overridden.get('traceparent')).toBe(sampledParent);
    expect(overridden.get('x-override')).toBe('1');
    expect(overridden.has('authorization')).toBe(false);
    expect(trackOutboundCall).toHaveBeenLastCalledWith({ method: 'PATCH', url: request.url });
    expect(createIds).not.toHaveBeenCalled();
  });

  it('uses the global fetch and creates valid identifiers when no context exists', async () => {
    const { trackOutboundCall } = recordingTracker({});
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response());
    vi.stubGlobal('fetch', fetch);
    try {
      const traced = createTracedFetch({ observability: { trackOutboundCall } });
      await traced('https://example.test/');
      const parent = new Headers(fetch.mock.calls[0]?.[1]?.headers).get('traceparent');
      expect(parent).toMatch(/^00-[a-f0-9]{32}-[a-f0-9]{16}-01$/);
      expect(parseTraceparent({ value: parent! })).toEqual({
        traceId: parent!.slice(3, 35),
        spanId: parent!.slice(36, 52),
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('passes through a transport error and ends the span even without valid trace IDs', async () => {
    const { trackOutboundCall, end } = recordingTracker({});
    const failure = new TypeError('network failed');
    const fetch = vi.fn<typeof globalThis.fetch>().mockRejectedValue(failure);
    const traced = createTracedFetch({ observability: { trackOutboundCall }, fetch, createIds: () => ({ ...ids, spanId: '' }) });
    const url = new URL('https://example.test/failing');
    await expect(traced(url)).rejects.toBe(failure);
    expect(trackOutboundCall).toHaveBeenCalledExactlyOnceWith({ method: 'GET', url: url.href });
    expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).has('traceparent')).toBe(false);
    expect(end).toHaveBeenCalledExactlyOnceWith({ error: failure });
  });

  it('still performs fetch if tracing cannot start', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response());
    const traced = createTracedFetch({
      observability: { trackOutboundCall: () => { throw new Error('tracker failed'); } },
      fetch, createIds: () => ids,
    });
    await expect(traced('https://example.test/')).resolves.toHaveProperty('status', 200);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
