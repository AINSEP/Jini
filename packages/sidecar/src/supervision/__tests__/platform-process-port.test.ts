import { afterEach, expect, test, vi } from 'vitest';

// This adapter has no injectable ports: substitute only its external platform dependency.
const platform = vi.hoisted(() => ({ snapshots: vi.fn(), stop: vi.fn(), wait: vi.fn() }));
vi.mock('@jini-ai/platform/process', () => ({
  listProcessSnapshots: platform.snapshots,
  stopProcesses: platform.stop,
  waitForProcessExit: platform.wait,
}));
import { platformProcessPort } from './platform-process-port.js';

afterEach(() => { vi.resetAllMocks(); });

test('snapshot adapter forwards explicit probe options and preserves process identities', async () => {
  const snapshots = [{ pid: 103, ppid: 101, command: 'worker' }, { pid: 101, ppid: 1, command: 'daemon' }];
  platform.snapshots.mockResolvedValue(snapshots);
  const options = { commandLines: false, timeoutMs: 73 };
  expect(await platformProcessPort.listProcessSnapshots({}, options)).toBe(snapshots);
  expect(platform.snapshots.mock.calls).toEqual([[{}, options]]);
});

test('snapshot adapter supplies empty default arguments', async () => {
  platform.snapshots.mockResolvedValue([]);
  expect(await platformProcessPort.listProcessSnapshots()).toEqual([]);
  expect(platform.snapshots.mock.calls).toEqual([[{}, {}]]);
});

test('stop adapter copies readonly PIDs and returns the full escalation result', async () => {
  const pids = Object.freeze([103, 101]);
  const result = { alreadyStopped: false, forcedPids: [103], matchedPids: [103, 101], remainingPids: [103], stoppedPids: [101] };
  platform.stop.mockResolvedValue(result);
  expect(await platformProcessPort.stopProcesses({ pids })).toBe(result);
  expect(platform.stop.mock.calls).toEqual([[[103, 101]]]);
  expect(platform.stop.mock.calls[0]![0]).not.toBe(pids);
  expect(pids).toEqual([103, 101]);
});
