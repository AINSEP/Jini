import { createRecordingReporter } from '@jini-ai/core/errors/testing';
import { expect, it, vi } from 'vitest';
import { createDaemonShutdownRoute } from '../daemon-status.js';

it.each([false, true])('reports one deferred shutdown fault (asynchronous=%s)', async asynchronous => {
  const id = 'ERR-AAAA-BBBB-CCCC-0001';
  const { reporter, reports } = createRecordingReporter({ ids: [id], iso: '2026-01-01T00:00:00Z' });
  const error = new Error('private shutdown detail');
  const deferred: Array<() => void> = [];
  const requestShutdown = vi.fn(asynchronous ? async () => { throw error; } : () => { throw error; });
  const route = createDaemonShutdownRoute({ deferShutdown: ({ callback }) => { deferred.push(callback); } });
  const reply = await route.handle({ input: undefined, deps: {
    getVersion: () => 'test', host: '127.0.0.1', getPort: () => 0, dataDir: '', isShuttingDown: () => false,
    requestShutdown,
  } }, { reporter });
  expect(reply).toEqual({ ok: true, value: { ok: true, scheduled: true } });
  expect(requestShutdown).not.toHaveBeenCalled();
  expect(deferred).toHaveLength(1);
  deferred[0]!();
  await new Promise<void>(resolve => setImmediate(resolve));
  expect(requestShutdown).toHaveBeenCalledTimes(1);
  expect(reports.map(report => [report.context.incidentId, report.error])).toEqual([[id, error]]);
});
