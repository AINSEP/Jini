import { once } from "node:events";
import { PassThrough } from "node:stream";
import { expect, it as test, vi } from "vitest";

import { watchParentDeath } from "../../index.js";
import { startOwnParentWatchdog, type ParentWatchdogEvent, type ParentWatchdogPorts } from "../parent-watchdog.js";

/**
 * @file The parent watchdog, driven entirely through hand-written fakes for the
 * process-level ports: only a reparent or a confirmed (`ESRCH`) death self-terminates; every
 * inconclusive signal error is skipped; the escape hatch disables the watchdog outright.
 */

function errno(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(code), { code });
}

function fakePorts({ env = {}, ppid = 100, signal = () => {} }: {
  env?: Record<string, string | undefined>; ppid?: number; signal?: (pid: number) => void;
} = {}) {
  const state = { ppid, exits: [] as number[], events: [] as ParentWatchdogEvent[], polls: [] as { callback: () => void; ms: number }[] };
  const ports: ParentWatchdogPorts = {
    env,
    envNames: { disable: "HOST_DISABLE_PARENT_WATCHDOG", devSupervisorPid: "HOST_DEV_SUPERVISOR_PID" },
    ppid: () => state.ppid,
    signalZero: signal,
    exit: (code) => void state.exits.push(code),
    report: (event) => void state.events.push(event),
    setInterval: (callback, ms) => void state.polls.push({ callback, ms }),
  };
  return { ports, state };
}

test("HOST_DISABLE_PARENT_WATCHDOG=1 disables the watchdog: no probe, no poll", () => {
  const signalled: number[] = [];
  const { ports, state } = fakePorts({ env: { HOST_DISABLE_PARENT_WATCHDOG: "1" }, signal: (pid) => void signalled.push(pid) });
  startOwnParentWatchdog(ports);
  expect(state.events).toEqual([{ kind: "disabled", disableEnvName: "HOST_DISABLE_PARENT_WATCHDOG" }]);
  expect(signalled).toEqual([]);
  expect(state.polls).toEqual([]);
});

test("a parent already gone at boot (ESRCH) self-terminates before arming the poll", () => {
  const { ports, state } = fakePorts({ ppid: 42, signal: () => { throw errno("ESRCH"); } });
  startOwnParentWatchdog(ports);
  expect(state.exits).toEqual([1]);
  expect(state.events).toEqual([{ kind: "parent-gone-at-boot", parentPid: 42 }]);
  expect(state.polls).toEqual([]);
});

test("an inconclusive boot probe (EPERM) still arms the 3s poll, which exits on a reparent", () => {
  const { ports, state } = fakePorts({ ppid: 42, signal: () => { throw errno("EPERM"); } });
  startOwnParentWatchdog(ports);
  expect(state.exits).toEqual([]);
  expect(state.polls.length).toBe(1);
  expect(state.polls[0]!.ms).toBe(3_000);
  state.polls[0]!.callback();
  expect(state.exits, "an unchanged parent is not a death").toEqual([]);
  state.ppid = 1;
  state.polls[0]!.callback();
  expect(state.exits).toEqual([1]);
  expect(state.events).toEqual([{ kind: "parent-reparented", parentPid: 42, currentPid: 1 }]);
});

test("an invalid HOST_DEV_SUPERVISOR_PID is reported and that check is disabled", () => {
  for (const raw of ["abc", "0", "-3", "1.5"]) {
    const signalled: number[] = [];
    const { ports, state } = fakePorts({ env: { HOST_DEV_SUPERVISOR_PID: raw }, signal: (pid) => void signalled.push(pid) });
    startOwnParentWatchdog(ports);
    expect(state.events).toEqual([{ kind: "invalid-supervisor-pid", envName: "HOST_DEV_SUPERVISOR_PID", raw }]);
    state.polls[0]!.callback();
    expect(signalled, `${raw}: only the boot parent probe ran; the supervisor is never signalled`).toEqual([100]);
    expect(state.exits).toEqual([]);
  }
});

test("a dev supervisor is probed each poll: alive or inconclusive continues, confirmed ESRCH exits", () => {
  let supervisor: "alive" | "eperm" | "gone" = "alive";
  const { ports, state } = fakePorts({ env: { HOST_DEV_SUPERVISOR_PID: "777" }, signal: (pid) => {
    if (pid !== 777) return;
    if (supervisor === "eperm") throw errno("EPERM");
    if (supervisor === "gone") throw errno("ESRCH");
  } });
  startOwnParentWatchdog(ports);
  const poll = state.polls[0]!.callback;
  poll();
  supervisor = "eperm";
  poll();
  expect(state.exits, "a live or inconclusive supervisor is never a self-kill").toEqual([]);
  supervisor = "gone";
  poll();
  expect(state.exits).toEqual([1]);
  expect(state.events).toEqual([{ kind: "supervisor-gone", supervisorPid: 777 }]);
});

function watchFixture() {
  const state = { ppid: 42 };
  const signalZero = vi.fn((_pid: number) => {});
  const cancel = vi.fn();
  const schedule = vi.fn((_callback: () => void, _ms: number) => cancel);
  return {
    state, signalZero, schedule, cancel,
    ports: { ppid: () => state.ppid, signalZero, schedule },
    tick: () => schedule.mock.calls[0]![0](),
    onParentDeath: vi.fn(),
  };
}

test("reparenting triggers shutdown once even if the old PID is still signalable", () => {
  const f = watchFixture();
  const dispose = watchParentDeath({ intervalMs: 20, onParentDeath: f.onParentDeath }, f.ports);
  expect(f.schedule).toHaveBeenCalledExactlyOnceWith(expect.any(Function), 20);
  f.tick();
  expect(f.signalZero.mock.calls).toEqual([[42], [42]]);
  expect(f.onParentDeath).not.toHaveBeenCalled();
  f.state.ppid = 1;
  f.tick();
  f.tick();
  dispose();
  expect(f.onParentDeath).toHaveBeenCalledTimes(1);
  expect(f.cancel).toHaveBeenCalledTimes(1);
});

test("a stable PPID still detects ESRCH and tolerates EPERM", () => {
  const f = watchFixture();
  watchParentDeath({ onParentDeath: f.onParentDeath }, f.ports);
  expect(f.schedule).toHaveBeenCalledExactlyOnceWith(expect.any(Function), 3000);
  f.signalZero.mockImplementationOnce(() => { throw errno("EPERM"); });
  f.tick();
  expect(f.onParentDeath).not.toHaveBeenCalled();
  f.signalZero.mockImplementationOnce(() => { throw errno("ESRCH"); });
  f.tick();
  expect(f.signalZero.mock.calls).toEqual([[42], [42], [42]]);
  expect(f.onParentDeath).toHaveBeenCalledTimes(1);
  expect(f.cancel).toHaveBeenCalledTimes(1);
});

test("a launch-time parent PID detects reparenting before the watch starts", () => {
  const f = watchFixture();
  watchParentDeath({ parentPid: 777, onParentDeath: f.onParentDeath }, f.ports);
  expect(f.onParentDeath).toHaveBeenCalledTimes(1);
  expect(f.signalZero).not.toHaveBeenCalled();
  expect(f.cancel).toHaveBeenCalledTimes(1);
});

test("a system PPID of zero never reaches the process-group probe", () => {
  const f = watchFixture();
  f.state.ppid = 0;
  const dispose = watchParentDeath({ onParentDeath: f.onParentDeath }, f.ports);
  f.tick();
  expect(f.signalZero).not.toHaveBeenCalled();
  expect(f.onParentDeath).not.toHaveBeenCalled();
  dispose();
});

test("a dedicated stdin pipe reaches EOF and cancels polling even while the PID is alive", async () => {
  const f = watchFixture();
  const stdin = new PassThrough();
  watchParentDeath({ stdin, onParentDeath: f.onParentDeath }, f.ports);
  const eof = once(stdin, "end");
  stdin.end("buffered data");
  await eof;
  f.tick();
  expect(f.onParentDeath).toHaveBeenCalledTimes(1);
  expect(f.cancel).toHaveBeenCalledTimes(1);
  expect(stdin.listenerCount("end")).toBe(0);
});

test("an already-ended pipe triggers shutdown during setup", async () => {
  const stdin = new PassThrough();
  const eof = once(stdin, "end");
  stdin.resume().end();
  await eof;
  const f = watchFixture();
  watchParentDeath({ stdin, onParentDeath: f.onParentDeath }, f.ports);
  expect(f.onParentDeath).toHaveBeenCalledTimes(1);
  expect(f.cancel).toHaveBeenCalledTimes(1);
  expect(stdin.listenerCount("end")).toBe(0);
});

test("manual disposal cancels the clock and removes the EOF listener", async () => {
  const f = watchFixture();
  const stdin = new PassThrough();
  const dispose = watchParentDeath({ stdin, onParentDeath: f.onParentDeath }, f.ports);
  expect(stdin.listenerCount("end")).toBe(1);
  dispose();
  dispose();
  expect(stdin.listenerCount("end")).toBe(0);
  expect(stdin.readableFlowing).toBe(false);
  const eof = once(stdin, "end");
  stdin.resume().end();
  await eof;
  f.tick();
  expect(f.signalZero.mock.calls).toEqual([[42]]);
  expect(f.onParentDeath).not.toHaveBeenCalled();
  expect(f.cancel).toHaveBeenCalledTimes(1);
});

test.each([0, -1, 1.5, NaN, 0x80000000])("rejects invalid explicit PID %s before probing", (parentPid) => {
  const f = watchFixture();
  expect(() => watchParentDeath({ parentPid, onParentDeath: f.onParentDeath }, f.ports)).toThrow(RangeError);
  expect(f.signalZero).not.toHaveBeenCalled();
  expect(f.schedule).not.toHaveBeenCalled();
});

test.each([0, -1, 1.5, Infinity, 0x80000000])("rejects invalid interval %s before scheduling", (intervalMs) => {
  const f = watchFixture();
  expect(() => watchParentDeath({ intervalMs, onParentDeath: f.onParentDeath }, f.ports)).toThrow(RangeError);
  expect(f.schedule).not.toHaveBeenCalled();
});

test("the public Node adapter registers and removes its interval", () => {
  vi.useFakeTimers();
  try {
    const onParentDeath = vi.fn();
    const dispose = watchParentDeath({ onParentDeath });
    expect(vi.getTimerCount()).toBe(1);
    expect(onParentDeath).not.toHaveBeenCalled();
    dispose();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});
