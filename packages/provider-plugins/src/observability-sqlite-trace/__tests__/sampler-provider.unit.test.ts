import { expect, it, vi } from 'vitest';
import { createSqliteObservabilityProvider, createSqliteTraceProvider } from '../index.js';
import { openTestTraceDatabase } from './trace-database.js';

const settings = { path: ':memory:', app: 'test', scenario: 'sampling', commit: 'one' };

it('records the processor usage from the run-aware sampler', async () => {
  using database = openTestTraceDatabase();
  const sampling = {
    role: 'daemon', readMemory: () => ({ rss: 100 }), readCpuCores: () => 0.75,
    schedule: () => () => {}, now: () => 42,
  };
  const trace = createSqliteTraceProvider(settings, { open: () => database.db, resourceSampling: sampling });
  try {
    trace.port.record({ kind: 'run_started', at: 42, traceId: 'trace', runId: 'run',
      agentId: 'agent', provider: null, model: null, sessionId: null, input: null, tags: [] });
    await trace.port.flush?.();
    expect(await database.db.query({ sql: 'SELECT cpu_cores FROM resource_samples' })).toEqual([{ cpu_cores: 0.75 }]);
  } finally {
    await trace.dispose({});
  }
});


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
  const sampling = { role: 'daemon', schedule, readMemory: () => ({ rss: 100 }), readMachineLoad1: () => 1.25, now: () => 42 };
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
  expect(await database.db.query({ sql: 'SELECT machine_load_1 FROM resource_samples' })).toEqual([{ machine_load_1: 1.25 }]);
  await obs.dispose({});
  expect(cancel).toHaveBeenCalledTimes(1);
  await trace.dispose({});
  expect(cancel).toHaveBeenCalledTimes(2);
});


it.each([
  [[], 'resourceSampling must be an object'],
  [{ role: 'daemon', readMemory: false }, 'resourceSampling.readMemory must be a function'],
  [{ role: 'daemon', onFailure: false }, 'resourceSampling.onFailure must be a function'],
  [{ role: 'daemon', pid: -1 }, 'resourceSampling.pid must be a non-negative safe integer'],
  [{ role: 'daemon', idleIntervalMs: NaN }, 'resourceSampling.idleIntervalMs must be a positive integer of milliseconds, got NaN'],
])('reports malformed sampling options before allocating a timer (%o)', (resourceSampling, message) => {
  const open = vi.fn();
  expect(() => createSqliteTraceProvider(settings, { open, resourceSampling })).toThrow(expect.objectContaining({
    code: 'sqlite_trace_invalid_sampling', message,
  }));
  expect(open).not.toHaveBeenCalled();
});
