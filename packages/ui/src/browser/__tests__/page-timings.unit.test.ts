import { describe, expect, it, vi } from 'vitest';
import { createNoopObservabilityPort } from '@jini-ai/core/contracts/observability';
import { createPageTimings, type LongTask, type PagePerformance } from '../page-timings.js';

function harness(_required: Record<string, never>) {
  let at = 0;
  const recordFinished = vi.fn();
  const stopLoad = vi.fn();
  const stopTasks = vi.fn();
  let loaded = () => {};
  let task: (entry: LongTask) => void = () => {};
  const performance: PagePerformance = {
    timeOrigin: 1000,
    navigationEntry: () => ({ startTime: 0, requestStart: 10, responseStart: 40, domContentLoadedEventEnd: 90, loadEventEnd: 120, transferSize: 2048 }),
    whenLoaded: ({ run }) => { loaded = run; return stopLoad; },
    observeLongTasks: ({ onTask }) => { task = onTask; return stopTasks; },
  };
  const timings = createPageTimings({
    observability: { ...createNoopObservabilityPort({}), recordFinished },
    clock: { now: () => at, wall: () => 5000 + at },
    performance,
  });
  return { timings, recordFinished, stopLoad, stopTasks, loaded: () => loaded(), task: (entry: LongTask) => task(entry), advance: (ms: number) => { at += ms; } };
}

describe('createPageTimings', () => {
  it('records the first load from the navigation entry', () => {
    const h = harness({});
    h.loaded();
    expect(h.recordFinished).toHaveBeenCalledWith({
      kind: 'page', name: 'page.load', startedAt: 1000, durationMs: 120, outcome: 'loaded', failed: false,
      attributes: { server_wait_ms: 30, dom_ready_ms: 90, load_ms: 120, transfer_bytes: 2048 },
    });
  });

  it('records a view once, with its first outcome', () => {
    const h = harness({});
    const view = h.timings.startView({ name: '/items/:id' });
    h.advance(75);
    view.ready();
    view.abandon();
    expect(h.recordFinished.mock.calls).toEqual([[{ kind: 'view', name: '/items/:id', startedAt: 5000, durationMs: 75, outcome: 'ready', failed: false }]]);
  });

  it('starts a view at the navigation time the host passes', () => {
    const h = harness({});
    h.advance(100);
    h.timings.startView({ name: '/items', navigatedAt: 40 }).ready();
    expect(h.recordFinished).toHaveBeenCalledWith(expect.objectContaining({ startedAt: 5040, durationMs: 60 }));
  });

  it('records a failed view with its code', () => {
    const h = harness({});
    h.timings.startView({ name: '/items' }).failed({ code: 'timeout' });
    expect(h.recordFinished).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'failed', failed: true, attributes: { error_code: 'timeout' } }));
  });

  it('records only long tasks over 200 ms', () => {
    const h = harness({});
    h.task({ startTime: 1, duration: 200 });
    h.task({ startTime: 2, duration: 250 });
    expect(h.recordFinished.mock.calls.map(([timing]) => timing.durationMs)).toEqual([250]);
  });

  it('removes its listeners and records nothing after dispose', () => {
    const h = harness({});
    const view = h.timings.startView({ name: '/items' });
    h.timings.dispose();
    view.ready();
    expect(h.stopLoad).toHaveBeenCalledOnce();
    expect(h.stopTasks).toHaveBeenCalledOnce();
    expect(h.recordFinished).not.toHaveBeenCalled();
  });

  it('keeps a failing port away from the page', () => {
    const h = harness({});
    h.recordFinished.mockImplementation(() => { throw new Error('disk full'); });
    expect(() => h.timings.startView({ name: '/items' }).ready()).not.toThrow();
  });
});
