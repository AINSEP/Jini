import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createInMemoryEventLog, type EventLog } from '../event-log.js';
import { createRunLifecycle } from '../run-lifecycle.js';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

it('stops the driver and commits end even if the timeout notice fails', async () => {
  const log = createInMemoryEventLog({});
  const error = new Error('Notice write failed');
  const eventLog: EventLog = {
    ...log,
    async append(input) {
      if (input.event === 'agent') throw error;
      return log.append(input);
    },
  };
  const onInternalError = vi.fn();
  const lifecycle = createRunLifecycle({ eventLog }, { onInternalError });
  const { run: { id: runId } } = await lifecycle.start({ contextRef: 'timeout' }, { inactivityTimeoutMs: 100 });
  const listener = vi.fn();
  lifecycle.onCancelRequested({ runId, listener });
  await vi.advanceTimersByTimeAsync(100);
  expect(onInternalError).toHaveBeenCalledWith({ source: 'inactivity-timeout', runId, error });
  expect(listener).toHaveBeenCalledExactlyOnceWith({ runId, reason: 'inactivity-watchdog' });
  expect(await lifecycle.get({ runId })).toMatchObject({ state: 'failed' });
});

it('stops later drivers even if an earlier cancel listener fails', async () => {
  const onInternalError = vi.fn();
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) }, { onInternalError });
  const { run: { id: runId } } = await lifecycle.start({ contextRef: 'timeout' }, { inactivityTimeoutMs: 100 });
  const error = new Error('Listener failed');
  const listener = vi.fn();
  lifecycle.onCancelRequested({ runId, listener: () => { throw error; } });
  lifecycle.onCancelRequested({ runId, listener });
  await vi.advanceTimersByTimeAsync(100);
  expect(onInternalError).toHaveBeenCalledWith({ source: 'inactivity-timeout', runId, error });
  expect(listener).toHaveBeenCalledExactlyOnceWith({ runId, reason: 'inactivity-watchdog' });
  expect(await lifecycle.get({ runId })).toMatchObject({ state: 'failed' });
});

it('starts a fresh configured watchdog on same-process resume', async () => {
  const lifecycle = createRunLifecycle({ eventLog: createInMemoryEventLog({}) });
  const { run: { id: runId } } = await lifecycle.start({ contextRef: 'resume' }, {
    inactivityTimeoutMs: 100, watchdog: { startupTimeoutMs: 200 },
  });
  await lifecycle.finish({ runId, status: 'failed', code: 1, signal: null, resumable: true });
  expect(await lifecycle.resume({ runId })).toMatchObject({ resumed: true });
  await vi.advanceTimersByTimeAsync(199);
  expect(await lifecycle.get({ runId })).toMatchObject({ state: 'running' });
  await vi.advanceTimersByTimeAsync(1);
  expect(await lifecycle.get({ runId })).toMatchObject({ state: 'failed' });
});
