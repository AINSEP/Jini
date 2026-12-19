import { describe, expect, it, vi } from 'vitest';
import { createResourceSampler, optionalProcessMemory, type ResourceSamplerOptions } from '../resource-sampler.js';
import type { ResourceSampleRecord } from '../contract.js';

function fakeTimers() {
  const timers = new Map<number, { delayMs: number; work: () => void }>();
  let next = 0;
  return {
    schedule({ delayMs, work }: { delayMs: number; work: () => void }) {
      const id = ++next;
      timers.set(id, { delayMs, work });
      return () => { timers.delete(id); };
    },
    delays: () => [...timers.values()].map(timer => timer.delayMs),
    fire() {
      const [entry] = timers.entries();
      if (!entry) throw new Error('no scheduled sample');
      timers.delete(entry[0]);
      entry[1].work();
    },
  };
}

type SamplerOverrides = Pick<ResourceSamplerOptions, 'readMemory' | 'readSqliteMemory' | 'readEventLogRetainedBytes' | 'onFailure'>;

function samplerFixture(extra: SamplerOverrides = {}) {
  const timers = fakeTimers();
  const samples: ResourceSampleRecord[] = [];
  let at = 0;
  const options: ResourceSamplerOptions = {
    role: 'daemon', pid: 42, now: () => at, readMemory: () => ({ rss: 100, heapUsed: 10, external: 2, arrayBuffers: 1 }),
    ...extra,
  };
  const sampler = createResourceSampler({ ...options, schedule: timers.schedule, record: sample => samples.push(sample) });
  return { sampler, timers, samples, at: (value: number) => { at = value; } };
}

describe('resource sampler', () => {
  it('samples every 60 s idle, every 10 s during a run, and immediately at each boundary', () => {
    const { sampler, timers, samples, at } = samplerFixture();
    expect(timers.delays()).toEqual([60_000]);
    timers.fire();
    expect(samples).toEqual([{ ts: 0, role: 'daemon', pid: 42, rss: 100, heapUsed: 10, external: 2, arrayBuffers: 1 }]);
    expect(timers.delays()).toEqual([60_000]);

    at(1_000);
    sampler.runStarted({ traceId: 'trace-1', runId: 'run-1' });
    expect(samples.at(-1)).toMatchObject({ ts: 1_000, traceId: 'trace-1', runId: 'run-1', turnId: null });
    expect(timers.delays()).toEqual([10_000]);

    at(2_000);
    sampler.turnStarted({ turnId: 'turn-1' });
    expect(samples.at(-1)).toMatchObject({ ts: 2_000, turnId: 'turn-1' });
    expect(timers.delays()).toEqual([10_000]);

    at(3_000);
    sampler.turnEnded({ turnId: 'turn-1' });
    expect(samples.at(-1)).toMatchObject({ ts: 3_000, turnId: 'turn-1' });

    at(4_000);
    sampler.runEnded();
    expect(samples.at(-1)).toMatchObject({ ts: 4_000, traceId: 'trace-1', runId: 'run-1' });
    expect(timers.delays()).toEqual([60_000]);
  });

  it('keeps active cadence until the last trace finishes and ignores unrelated boundaries', () => {
    const { sampler, timers, samples } = samplerFixture();
    sampler.runStarted({ traceId: 'a', runId: 'one' });
    sampler.runStarted({ traceId: 'b', runId: 'two' });
    sampler.turnStarted({ traceId: 'a', turnId: 'current' });
    sampler.runEnded({ traceId: 'b' });
    sampler.runEnded({ traceId: 'missing' });
    sampler.turnEnded({ traceId: 'b', turnId: 'late' });
    expect(samples).toHaveLength(4);
    expect(timers.delays()).toEqual([10_000]);
    timers.fire();
    expect(samples.at(-1)).toMatchObject({ traceId: 'a', runId: 'one', turnId: 'current' });
    sampler.runEnded({ traceId: 'a' });
    expect(timers.delays()).toEqual([60_000]);
  });

  it('stamps sqlite and event-log readings when the host can read them', () => {
    const { sampler, samples } = samplerFixture({
      readSqliteMemory: () => 5_000, readEventLogRetainedBytes: () => 90_000,
    });
    sampler.sample();
    expect(samples).toEqual([{ ts: 0, role: 'daemon', pid: 42, rss: 100, heapUsed: 10, external: 2, arrayBuffers: 1,
      sqliteMemoryUsed: 5_000, eventLogRetainedBytes: 90_000 }]);
  });

  it('ignores a turn boundary with no active run', () => {
    const { sampler, samples } = samplerFixture();
    sampler.turnStarted({ turnId: 'stray' });
    expect(samples).toEqual([]);
  });

  it('records nothing when the process meter is unavailable, and reports a throwing reader', () => {
    const onFailure = vi.fn();
    const { sampler, samples } = samplerFixture({ readMemory: () => undefined, onFailure });
    sampler.sample();
    expect(samples).toEqual([]);
    expect(onFailure).not.toHaveBeenCalled();
  });

  it('contains a throwing memory reader or sqlite reader and keeps sampling', () => {
    const onFailure = vi.fn();
    const { sampler, samples, timers } = samplerFixture({
      readSqliteMemory: () => { throw new Error('sqlite memory unavailable'); }, onFailure,
    });
    sampler.sample();
    expect(samples).toHaveLength(1);
    expect(samples[0]).not.toHaveProperty('sqliteMemoryUsed');
    expect(onFailure).toHaveBeenCalledTimes(1);

    expect(timers.delays()).toEqual([60_000]);

    const meterFailure = vi.fn();
    const failing = samplerFixture({
      readMemory: () => { throw new Error('meter gone'); }, onFailure: meterFailure,
    });
    failing.sampler.sample();
    expect(failing.samples).toEqual([]);
    expect(meterFailure).toHaveBeenCalledTimes(1);
    expect(failing.timers.delays()).toEqual([60_000]);
  });

  it('stops scheduling once stopped', () => {
    const { sampler, timers } = samplerFixture();
    sampler.stop();
    expect(timers.delays()).toEqual([]);
  });

  it('refuses an unknown process role and a non-positive interval with specific text', () => {
    expect(() => createResourceSampler({ role: 'browser' as never, record: () => {} }))
      .toThrow('resourceSampling.role must be one of site-server, daemon, renderer, main, cli-child, got "browser"');
    expect(() => createResourceSampler({ role: 'daemon', activeIntervalMs: 0, record: () => {} }))
      .toThrow('resourceSampling.activeIntervalMs must be a positive integer of milliseconds, got 0');
  });
});

it('omits unsupported process counters and preserves zero counters', () => {
  expect(optionalProcessMemory({ rss: 100, heapUsed: 0, external: undefined, arrayBuffers: 24 }))
    .toStrictEqual({ heapUsed: 0, arrayBuffers: 24 });
  expect(optionalProcessMemory({ rss: 100, external: 5 })).toStrictEqual({ external: 5 });
});

it('contains clock failures at boundaries and on ticks and keeps active sampling', () => {
  const timers = fakeTimers();
  const failure = new Error('clock disconnected');
  const now = vi.fn(() => 42).mockImplementationOnce(() => { throw failure; })
    .mockImplementationOnce(() => { throw failure; });
  const report = vi.fn(() => { throw new Error('reporter disconnected'); });
  const record = vi.fn();
  const sampler = createResourceSampler({ role: 'daemon', now, record, onFailure: report,
    readMemory: () => ({ rss: 100 }), schedule: timers.schedule });
  expect(() => sampler.runStarted({ traceId: 'a', runId: 'one' })).not.toThrow();
  expect(() => timers.fire()).not.toThrow();
  expect(record).not.toHaveBeenCalled();
  expect(report.mock.calls).toEqual(Array.from({ length: 2 }, () => [{ error: expect.objectContaining({
    code: 'sqlite_trace_sample_failed', message: 'Resource sampling failed while reading the sampling clock', cause: failure,
  }) }]));
  expect(timers.delays()).toEqual([10_000]);
  timers.fire();
  expect(record).toHaveBeenCalledExactlyOnceWith({ ts: 42, role: 'daemon', pid: process.pid, rss: 100,
    traceId: 'a', runId: 'one', turnId: null });
  sampler.stop();
  expect(timers.delays()).toEqual([]);
});

it('attempts every overlapping run when an earlier sample write throws', () => {
  const timers = fakeTimers();
  const failure = new Error('write rejected');
  const onFailure = vi.fn();
  const record = vi.fn<(sample: ResourceSampleRecord) => void>();
  const sampler = createResourceSampler({ role: 'daemon', now: () => 42, record, onFailure,
    readMemory: () => ({ rss: 100 }), schedule: timers.schedule });
  sampler.runStarted({ traceId: 'a', runId: 'one' });
  sampler.runStarted({ traceId: 'b', runId: 'two' });
  record.mockClear().mockImplementationOnce(() => { throw failure; });
  expect(() => timers.fire()).not.toThrow();
  expect(record.mock.calls.map(([sample]) => sample.runId)).toEqual(['one', 'two']);
  expect(onFailure).toHaveBeenCalledExactlyOnceWith({ error: expect.objectContaining({
    code: 'sqlite_trace_sample_failed', message: 'Resource sampling failed while recording a sample', cause: failure,
  }) });
  sampler.stop();
  expect(timers.delays()).toEqual([]);
});

it.each(['activeIntervalMs', 'idleIntervalMs'] as const)('checks the native timer range for %s', field => {
  vi.useFakeTimers();
  try {
    const options = { role: 'daemon', record: vi.fn() } as const;
    const sampler = createResourceSampler({ ...options, [field]: 2_147_483_647 });
    expect(vi.getTimerCount()).toBe(1);
    sampler.stop();
    expect(() => createResourceSampler({ ...options, [field]: 2_147_483_648 })).toThrow(expect.objectContaining({
      code: 'sqlite_trace_invalid_sampling', message: 'resourceSampling.' + field + ' must not exceed 2147483647 ms with the native scheduler',
    }));
    expect(vi.getTimerCount()).toBe(0);
    const timers = fakeTimers();
    const custom = createResourceSampler({ ...options, idleIntervalMs: 2_147_483_648, schedule: timers.schedule });
    expect(timers.delays()).toEqual([2_147_483_648]);
    custom.stop();
  } finally {
    vi.useRealTimers();
  }
});
