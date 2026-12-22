import { describe, expect, it } from 'vitest';
import { timingExamplesRoute, timingsRoute, type TimingsRouteDeps } from '../timings.js';

const authorize = async () => {};

function read(deps: TimingsRouteDeps) {
  return timingsRoute.handle({ input: { query: { kind: 'view', since: '10' } }, deps, authorize } as never, {});
}

describe('timing routes', () => {
  it('reads slowest first with the asked filters', async () => {
    const asked: unknown[] = [];
    const result = await read({ timings: { readTimings: async (query) => { asked.push(query); return { rows: [], truncated: false }; }, readSlowest: async () => [], readExamples: async () => [] } });
    expect(asked).toEqual([{ since: 10, kinds: ['view'], sort: 'p95', limit: 500 }]);
    expect(result).toEqual({ ok: true, value: { recording: true, rows: [], truncated: false } });
  });

  it('says when nothing is recording', async () => {
    expect(await read({})).toEqual({ ok: true, value: { recording: false, rows: [], truncated: false } });
  });

  it('asks for the examples of one row', async () => {
    const asked: unknown[] = [];
    const deps: TimingsRouteDeps = { timings: { readTimings: async () => ({ rows: [], truncated: false }), readSlowest: async () => [], readExamples: async (query) => { asked.push(query); return []; } } };
    const result = await timingExamplesRoute.handle({ input: { query: { kind: 'view', name: '/a' } }, deps, authorize } as never, {});
    expect(asked).toEqual([{ kind: 'view', name: '/a' }]);
    expect(result).toEqual({ ok: true, value: { examples: [] } });
  });
});
