/** @file The process watch: refused settings, a failing sink, the Node timer, and nothing to save to. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InvalidObservabilityInterval, createProcessWatch } from '../process-watch.js';

afterEach(() => { vi.useRealTimers(); });

describe('createProcessWatch', () => {
  it('refuses an interval Node cannot use', () => {
    const signals = { record: vi.fn() };
    for (const intervalMs of [0, 1.5, 2_147_483_648]) {
      expect(() => createProcessWatch({ signals, role: 'server' }, { sampling: { intervalMs } })).toThrow(InvalidObservabilityInterval);
    }
  });

  it('samples on the Node timer until stopped, and reports a reading it could not save', () => {
    vi.useFakeTimers();
    const onFailure = vi.fn();
    const record = vi.fn(() => { throw new Error('disk full'); });
    const watch = createProcessWatch({ signals: { record }, role: 'server' }, { sampling: { intervalMs: 100 }, freezes: false, onFailure });
    vi.advanceTimersByTime(100);
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ kind: 'resource_sample', role: 'server' }));
    expect(onFailure).toHaveBeenCalledWith({ error: expect.objectContaining({ message: expect.stringContaining('OBSERVABILITY_PROCESS_WATCH_FAILED') }) });
    expect(watch.measure({ operation: 'work', work: () => 7 })).toBe(7);
    watch.stop();
    vi.advanceTimersByTime(500);
    expect(record).toHaveBeenCalledTimes(1);
  });

  it('samples registered agent processes and computes CPU from consecutive observations', async () => {
    vi.useFakeTimers();
    const record = vi.fn();
    const agentProcesses = vi.fn()
      .mockResolvedValueOnce([{ pid: 41, rssBytes: 500, cpuSeconds: 4 }])
      .mockResolvedValueOnce([{ pid: 41, rssBytes: 700, cpuSeconds: 4.5 }, { pid: 42, rssBytes: 600, cpuSeconds: 2 }])
      .mockResolvedValueOnce([{ pid: 42, rssBytes: 600, cpuSeconds: 1 }]);
    const watch = createProcessWatch({ signals: { record }, role: 'server' }, {
      sampling: { intervalMs: 1_000, agentProcesses },
      host: { monotonicNow: Date.now }, freezes: false,
    });
    await vi.advanceTimersByTimeAsync(3_000);
    const samples = record.mock.calls.map(([row]) => row).filter(row => row.role === 'cli-child');
    expect(samples).toMatchObject([
      { pid: 41, rss: 500, cpuCores: null }, { pid: 41, rss: 700, cpuCores: 0.5 },
      { pid: 42, rss: 600, cpuCores: null }, { pid: 42, rss: 600, cpuCores: null },
    ]);
    expect(samples[0]).toMatchObject({ heapUsed: null, external: null, arrayBuffers: null });
    watch.stop();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(agentProcesses).toHaveBeenCalledTimes(3);
  });

  it('only runs the work when there is nowhere to save', () => {
    const watch = createProcessWatch({ signals: undefined, role: 'server' });
    expect(watch.measure({ operation: 'work', work: () => 'done' })).toBe('done');
    watch.stop();
  });
});
