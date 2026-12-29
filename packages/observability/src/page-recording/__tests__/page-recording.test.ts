import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';
import type { ObservabilityPort } from '@jini-ai/core/contracts/observability';
import { recordPage, recordWindowErrors, type PageEntry, type PageEnvironment, type PageEvent } from '../index.js';

function fakePage() {
  const listeners = new Map<string, Array<(event: PageEvent) => void>>();
  const observers = new Map<string, (entries: PageEntry[]) => void>();
  const document = { visibilityState: 'visible' };
  const environment: PageEnvironment = {
    document,
    addEventListener: (type, listener) => { listeners.set(type, [...listeners.get(type) ?? [], listener]); },
    removeEventListener: type => { listeners.delete(type); },
    performance: { getEntriesByType: () => [{ name: '', startTime: 0, duration: 0, responseStart: 12 }] },
    PerformanceObserver: class {
      static supportedEntryTypes = ['paint', 'largest-contentful-paint', 'layout-shift', 'event'];
      constructor(private readonly callback: (list: { getEntries(): PageEntry[] }) => void) {}
      observe({ type }: { type?: string }) { observers.set(type!, entries => this.callback({ getEntries: () => entries })); }
      takeRecords() { return []; }
      disconnect() {}
    },
  };
  const emit = (type: string, event: PageEvent = {}) => { for (const listener of listeners.get(type) ?? []) listener(event); };
  const entry = (type: string, fields: Partial<PageEntry>) => observers.get(type)!([{ name: '', startTime: 0, duration: 0, ...fields }]);
  return { environment, emit, entry, document, listeners };
}

it('sends one paint record for each view and reports window errors', () => {
  const page = fakePage();
  const record = vi.fn();
  const reportError = vi.fn();
  const observability = { reportError } as unknown as ObservabilityPort;
  const recording = recordPage({ observability, page: '/posts' }, { signals: { record }, environment: page.environment });

  page.entry('paint', { name: 'first-contentful-paint', startTime: 30 });
  page.entry('largest-contentful-paint', { startTime: 80 });
  page.entry('layout-shift', { startTime: 100, value: 0.1 });
  page.entry('layout-shift', { startTime: 500, value: 0.2 });
  page.entry('layout-shift', { startTime: 9000, value: 0.05 });
  page.entry('event', { interactionId: 1, duration: 120 });
  recording.moved({ page: '/posts/:id' });
  page.document.visibilityState = 'hidden';
  page.emit('visibilitychange');
  page.emit('pagehide');

  expect(record.mock.calls.map(([signal]) => signal)).toEqual([
    expect.objectContaining({ page: '/posts', navigation: 'first_load', firstContentMs: 30, largestContentMs: 80,
      firstByteMs: 12, interactionDelayMs: 120, layoutShift: expect.closeTo(0.3) }),
    expect.objectContaining({ page: '/posts/:id', navigation: 'in_app', firstContentMs: null, firstByteMs: null,
      interactionDelayMs: null, layoutShift: 0 }),
  ]);
  const error = new Error('boom');
  page.emit('error', { error });
  expect(reportError).toHaveBeenCalledWith({ error, context: { operation: 'window.error', origin: 'window', attributes: { 'page.route': '/posts/:id' } } });
  recording.dispose();
  expect(page.listeners.size).toBe(0);
});

it('reports an error thrown in another window with its message and stack', () => {
  const frame = fakePage();
  const reportError = vi.fn();
  const detach = recordWindowErrors({ observability: { reportError } as unknown as ObservabilityPort, environment: frame.environment });
  const foreign = runInNewContext('new TypeError("frame failed")') as { stack: string };
  expect(foreign).not.toBeInstanceOf(Error);

  frame.emit('error', { error: foreign });

  const { error, context } = reportError.mock.calls[0]![0] as { error: Error; context: unknown };
  expect(error).toBeInstanceOf(Error);
  expect(error).toMatchObject({ name: 'TypeError', message: 'frame failed', stack: foreign.stack });
  expect(context).toEqual({ operation: 'window.error', origin: 'window' });

  const grouped = runInNewContext('Object.assign(new Error("all failed", { cause: "offline" }), { code: "E_ALL", errors: [new Error("one")] })') as unknown;
  frame.emit('error', { error: grouped });
  expect((reportError.mock.calls[1]![0] as { error: unknown }).error)
    .toMatchObject({ code: 'E_ALL', cause: 'offline', errors: [{ message: 'one' }] });
  detach();
  expect(frame.listeners.size).toBe(0);
});

it("ignores the browser's resize loop notice and still reports real errors", () => {
  const page = fakePage();
  const reportError = vi.fn();
  recordWindowErrors({ observability: { reportError } as unknown as ObservabilityPort, environment: page.environment });

  page.emit('error', { error: null, message: 'ResizeObserver loop completed with undelivered notifications.' });
  page.emit('error', { message: 'ResizeObserver loop limit exceeded' });
  expect(reportError).not.toHaveBeenCalled();

  const thrown = new Error('ResizeObserver loop limit exceeded');
  page.emit('error', { error: thrown, message: 'ResizeObserver loop limit exceeded' });
  page.emit('error', { error: null, message: 'Script error.' });
  expect(reportError).toHaveBeenCalledTimes(2);
  expect(reportError).toHaveBeenNthCalledWith(1, { error: thrown, context: { operation: 'window.error', origin: 'window' } });
});
