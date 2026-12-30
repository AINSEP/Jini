import { expect, it, vi } from 'vitest';
import { createHelperProcessSupervisor, type HelperChild } from '../../process.js';

const flush = () => new Promise<void>(resolve => setImmediate(resolve));

function fakeChild() {
  let resolveExit!: (exit: Awaited<HelperChild['exited']>) => void;
  const exited = new Promise<Awaited<HelperChild['exited']>>(resolve => { resolveExit = resolve; });
  const exit = () => resolveExit({ code: 1, signal: null });
  return { exited, exit, stop: vi.fn(async () => { exit(); }) };
}

function clock() {
  let now = 0;
  const timers = new Map<() => void, number>();
  const schedule = vi.fn(({ delayMs, callback }: { delayMs: number; callback: () => void }) => {
    timers.set(callback, now + delayMs);
    return () => { timers.delete(callback); };
  });
  return {
    now: () => now, scheduler: { schedule }, timers,
    async advance(ms: number) {
      now += ms;
      for (const [callback, at] of timers) {
        if (at > now) continue;
        timers.delete(callback);
        callback();
      }
      await flush();
    },
  };
}

it('backs off across losses and resumes on a manual restart', async () => {
  const time = clock();
  const children = Array.from({ length: 4 }, fakeChild);
  let next = 0;
  const start = vi.fn(() => children[next++]!);
  const onLost = vi.fn();
  const onRestarted = vi.fn();
  const helper = createHelperProcessSupervisor(
    { ...time, start, onLost, onRestarted }, { initialDelayMs: 10, restartLimit: 2, windowMs: 100 },
  );

  expect(helper.state).toEqual({ status: 'stopped' });
  await helper.restart();
  expect(helper.state).toEqual({ status: 'running' });
  children[0]!.exit();
  await flush();
  expect(helper.state).toEqual({ status: 'restarting' });
  expect(time.scheduler.schedule.mock.calls.map(([timer]) => timer.delayMs)).toEqual([10]);
  await time.advance(9);
  expect(start).toHaveBeenCalledTimes(1);
  await time.advance(1);
  children[1]!.exit();
  await time.advance(0);
  expect(time.scheduler.schedule.mock.calls.map(([timer]) => timer.delayMs)).toEqual([10, 20]);
  await time.advance(20);
  children[2]!.exit();
  await flush();
  expect(helper.state).toEqual({ status: 'failed',
    message: 'The helper process stopped after reaching its limit of 2 automatic restarts within 100 ms. Check the helper and select Restart to try again.' });
  expect(time.timers.size).toBe(0);
  expect(start).toHaveBeenCalledTimes(3);
  expect(onLost.mock.calls).toEqual(Array.from({ length: 3 }, () => [{ kind: 'exit', exit: { code: 1, signal: null } }]));

  await helper.restart();
  expect(helper.state).toEqual({ status: 'running' });
  expect(onRestarted.mock.calls.map(([child]) => child)).toEqual(children);
  await helper.stop();
  expect(children[3]!.stop).toHaveBeenCalledOnce();
  expect(helper.state).toEqual({ status: 'stopped' });
  expect(onLost).toHaveBeenCalledTimes(3);
});

it('renews the retry budget after a quiet window and cancels a waiting retry on stop', async () => {
  const time = clock();
  const children = [fakeChild(), fakeChild()];
  let next = 0;
  const start = vi.fn(() => children[next++]!);
  const helper = createHelperProcessSupervisor({ ...time, start }, { initialDelayMs: 5, restartLimit: 1, windowMs: 50 });

  await helper.restart();
  children[0]!.exit();
  await flush();
  await time.advance(5);
  await time.advance(50);
  children[1]!.exit();
  await flush();
  expect(time.scheduler.schedule.mock.calls.map(([timer]) => timer.delayMs)).toEqual([5, 5]);
  await helper.stop();
  expect(time.timers.size).toBe(0);
  await time.advance(100);
  expect(start).toHaveBeenCalledTimes(2);
  expect(helper.state).toEqual({ status: 'stopped' });
});

it('stops a child that finishes starting during shutdown', async () => {
  const time = clock();
  const child = fakeChild();
  let ready!: (child: HelperChild) => void;
  const start = vi.fn(() => new Promise<HelperChild>(resolve => { ready = resolve; }));
  const onRestarted = vi.fn();
  const onLost = vi.fn();
  const helper = createHelperProcessSupervisor({ ...time, start, onRestarted, onLost });

  const starting = helper.restart();
  await flush();
  const stopping = helper.stop();
  ready(child);
  await Promise.all([starting, stopping]);
  expect(child.stop).toHaveBeenCalledOnce();
  expect(onRestarted).not.toHaveBeenCalled();
  expect(onLost).not.toHaveBeenCalled();
  expect(time.timers.size).toBe(0);
  expect(helper.state).toEqual({ status: 'stopped' });
});

it('uses a new launch attempt when starting the helper fails', async () => {
  const time = clock();
  const cause = new Error('helper unavailable');
  const child = fakeChild();
  const start = vi.fn<() => Promise<HelperChild>>().mockRejectedValueOnce(cause).mockResolvedValueOnce(child);
  const onLost = vi.fn();
  const helper = createHelperProcessSupervisor({ ...time, start, onLost }, { initialDelayMs: 10 });

  await helper.restart();
  expect(helper.state).toEqual({ status: 'restarting' });
  expect(onLost).toHaveBeenCalledExactlyOnceWith({ kind: 'start', cause });
  await time.advance(10);
  expect(start).toHaveBeenCalledTimes(2);
  expect(helper.state).toEqual({ status: 'running' });
  await helper.stop();
  expect(child.stop).toHaveBeenCalledOnce();
  expect(time.timers.size).toBe(0);
});

it('reports the real error from a scheduler, an observer and a failed stop', async () => {
  const time = clock();
  const stuck = fakeChild();
  const stopError = new Error('stop refused');
  stuck.stop.mockRejectedValueOnce(stopError);
  const children = [fakeChild(), stuck];
  let next = 0;
  const restartError = new Error('restart observer broke');
  const lossError = new Error('loss observer broke');
  const logger = { warn: vi.fn() };
  const helper = createHelperProcessSupervisor({
    ...time, logger, start: () => children[next++]!,
    scheduler: { schedule: () => { throw new Error('no timer left'); } },
    onRestarted: () => { throw restartError; },
    onLost: async () => { throw lossError; },
  });

  await helper.restart();
  children[0]!.exit();
  await flush();
  expect(helper.state).toEqual({ status: 'failed',
    message: 'The helper process stopped and its restart could not be scheduled (no timer left). Select Restart to try again.' });
  expect(logger.warn.mock.calls.map(([, detail]) => detail.error)).toEqual([restartError, lossError]);

  await helper.restart();
  logger.warn.mockClear();
  await expect(helper.stop()).rejects.toThrow('The helper process could not be stopped.');
  await flush();
  expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
    { message: '[cleanup] helper process operation failed' },
    { meta: { step: 'helper process operation' }, error: expect.objectContaining({ cause: stopError }) },
  );
});
