import { describe, expect, it } from 'vitest';
import { parseBrowserTiming, slowestTimingsRoute, timingsRoute, type TimingsRouteDeps } from '../timings.js';

const authorize = async () => {};

function read(deps: TimingsRouteDeps) {
  return timingsRoute.handle({ input: { query: { kind: 'view', since: '10' } }, deps, authorize } as never, {});
}

describe('timing routes', () => {
  it('reads slowest first with the asked filters', async () => {
    const asked: unknown[] = [];
    const result = await read({ timings: { readTimings: async (query) => { asked.push(query); return { rows: [], truncated: false }; }, readSlowest: async () => [] } });
    expect(asked).toEqual([{ since: 10, kinds: ['view'], sort: 'p95', limit: 500 }]);
    expect(result).toEqual({ ok: true, value: { recording: true, rows: [], truncated: false } });
  });

  it('says when nothing is recording', async () => {
    expect(await read({})).toEqual({ ok: true, value: { recording: false, rows: [], truncated: false } });
  });

  it('returns only the examples with the exact name', async () => {
    const trace = (name: string) => ({ traceId: null, span: { spanId: name, parentSpanId: null, kind: 'view', name, startedAt: 1, durationMs: 2, failed: false }, children: [], childrenTruncated: false });
    const deps: TimingsRouteDeps = { timings: { readTimings: async () => ({ rows: [], truncated: false }), readSlowest: async () => [trace('/a/b'), trace('/a')] } };
    const result = await slowestTimingsRoute.handle({ input: { query: { kind: 'view', name: '/a' } }, deps, authorize } as never, {});
    expect(result).toEqual({ ok: true, value: { traces: [trace('/a')] } });
  });

  it('takes a page timing and refuses a raw address as its name', () => {
    const body = { kind: 'view', name: '/items/:id', startedAt: 1, durationMs: 2, outcome: 'ready', failed: false, extra: 'dropped' };
    const { extra: _extra, ...kept } = body;
    expect(parseBrowserTiming({ body })).toEqual({ ok: true, operation: kept });
    expect(parseBrowserTiming({ body: { ...body, name: '/items?token=x' } })).toEqual({ ok: false, field: 'name' });
  });
});
