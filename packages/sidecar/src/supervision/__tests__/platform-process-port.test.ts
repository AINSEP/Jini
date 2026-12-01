import { afterEach, expect, it, vi } from 'vitest';
import * as platform from '@jini-ai/platform/process';
import { platformProcessPort } from './platform-process-port.js';

afterEach(() => vi.restoreAllMocks());

it('forwards snapshot options and preserves every returned process identity', async () => {
  const snapshots = [{ pid: 73, ppid: 2, command: 'fixture --worker' }];
  const list = vi.spyOn(platform, 'listProcessSnapshots').mockResolvedValue(snapshots);
  expect(await platformProcessPort.listProcessSnapshots({}, { timeoutMs: 321, commandLines: false })).toBe(snapshots);
  expect(await platformProcessPort.listProcessSnapshots()).toBe(snapshots);
  expect(list.mock.calls).toEqual([[{}, { timeoutMs: 321, commandLines: false }], [{}, {}]]);
});

it('copies readonly stop pids and returns the platform stop outcome unchanged', async () => {
  const pids = Object.freeze([73, null, 18, undefined]);
  const outcome = { alreadyStopped: false, forcedPids: [73], matchedPids: [73, 18], remainingPids: [], stoppedPids: [73, 18] };
  const stop = vi.spyOn(platform, 'stopProcesses').mockResolvedValue(outcome);
  expect(await platformProcessPort.stopProcesses({ pids })).toBe(outcome);
  expect(stop.mock.calls).toEqual([[[73, null, 18, undefined]]]);
  expect(stop.mock.calls[0]![0]).not.toBe(pids);
  expect(pids).toEqual([73, null, 18, undefined]);
});

it('forwards wait deadlines and preserves a timeout result', async () => {
  const wait = vi.spyOn(platform, 'waitForProcessExit').mockResolvedValue(false);
  expect(await platformProcessPort.waitForProcessExit({ pid: 73 }, { timeoutMs: 8 })).toBe(false);
  expect(await platformProcessPort.waitForProcessExit({ pid: 18 })).toBe(false);
  expect(wait.mock.calls).toEqual([[73, 8], [18, undefined]]);
});
