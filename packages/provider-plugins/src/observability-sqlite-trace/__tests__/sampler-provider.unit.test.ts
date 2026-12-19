import { expect, it, vi } from 'vitest';
import { createSqliteObservabilityProvider, createSqliteTraceProvider } from '../index.js';
import { openTestTraceDatabase } from './trace-database.js';

const settings = { path: ':memory:', app: 'test', scenario: 'sampling', commit: 'one' };

it.each(['mintId', 'now'])('validates %s before starting any observability resources', field => {
  const open = vi.fn();
  const schedule = vi.fn(() => vi.fn());
  expect(() => createSqliteObservabilityProvider(settings, {
    open, resourceSampling: { role: 'daemon', schedule }, [field]: false,
  })).toThrow(field + ' must be a function');
  expect(open).not.toHaveBeenCalled();
  expect(schedule).not.toHaveBeenCalled();
});

it('assigns one run-aware sampler to the AI trace factory when both factories are used', async () => {
  using database = openTestTraceDatabase();
  const open = vi.fn(() => database.db);
  const cancel = vi.fn();
  const schedule = vi.fn(() => cancel);
  const sampling = { role: 'daemon', schedule, readMemory: () => ({ rss: 100 }), now: () => 42 };
  expect(() => createSqliteObservabilityProvider(settings, { open, resourceSampling: sampling }))
    .toThrow(expect.objectContaining({
      code: 'sqlite_trace_invalid_sampling', message: 'resourceSampling belongs on the ai_trace/sqlite_trace provider',
    }));
  expect(open).not.toHaveBeenCalled();
  expect(schedule).not.toHaveBeenCalled();
  const obs = createSqliteObservabilityProvider(settings, { open });
  const trace = createSqliteTraceProvider(settings, { open, resourceSampling: sampling });
  expect(schedule).toHaveBeenCalledTimes(1);
  trace.port.record({ kind: 'run_started', at: 42, traceId: 'trace', runId: 'run',
    agentId: 'agent', provider: null, model: null, sessionId: null, input: null, tags: [] });
  await trace.port.flush?.();
  expect(await database.db.query({ sql: 'SELECT run_id, rss FROM resource_samples' })).toEqual([{ run_id: 'run', rss: 100 }]);
  await obs.dispose({});
  expect(cancel).toHaveBeenCalledTimes(1);
  await trace.dispose({});
  expect(cancel).toHaveBeenCalledTimes(2);
});
