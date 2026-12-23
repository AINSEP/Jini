import { describe, expect, it } from 'vitest';
import { timingExamplesRoute, timingsClearRoute, timingsRoute, type TimingsRouteDeps } from '../timings.js';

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

  it('passes every filter and clears only after asking for write access', async () => {
    const asked: unknown[] = [];
    const permissions: string[] = [];
    const deps: TimingsRouteDeps = {
      timings: { readTimings: async (query) => { asked.push(query); return { rows: [], truncated: false }; }, readSlowest: async () => [], readExamples: async () => [] },
      clearTimings: async () => ({ removed: 3 }),
    };
    const record = async ({ permission }: { permission: string }) => { permissions.push(permission); };
    await timingsRoute.handle({ input: { query: { kind: 'turn,run', since: '0', sort: 'count', appVersion: '1.2.0', arch: 'arm64' } }, deps, authorize: record } as never, {});
    const cleared = await timingsClearRoute.handle({ input: {}, deps, authorize: record } as never, {});
    expect(asked).toEqual([{ since: 0, kinds: ['turn', 'run'], appVersion: '1.2.0', arch: 'arm64', sort: 'count', limit: 500 }]);
    expect(permissions).toEqual(['system.read', 'system.write']);
    expect(cleared).toEqual({ ok: true, value: { removed: 3 } });
  });
});
