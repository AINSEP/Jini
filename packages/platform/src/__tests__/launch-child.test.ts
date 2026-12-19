import type { ChildProcess, SpawnOptions } from "node:child_process";
import { EventEmitter } from "node:events";
import { win32 } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { launchChild, QUIT_SIGNALS, stopAll, watchParentAndExit } from "../process.js";
import { register } from "../process/registry.js";

function fake(pid = 8100) {
  const emitter = Object.assign(new EventEmitter(), { pid, kill: vi.fn(), unref: vi.fn() });
  const spawn = vi.fn((_spec: { command: string; args: readonly string[] }, _settings: SpawnOptions) =>
    emitter as unknown as ChildProcess);
  const signalProcess = vi.fn<typeof process.kill>(() => true);
  const options = { platform: "linux" as const, spawn, signalProcess };
  return { emitter, spawn, signalProcess, options };
}

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it("keeps stdio positions, installs one IPC channel and leaves the caller's environment alone", async () => {
  const { options, emitter, spawn, signalProcess } = fake();
  const env = { PATH: "/bin" };
  const child = launchChild({ command: "tool", args: ["a b"], env, cwd: "/work", stdio: ["ignore", 1, 2, "pipe"] }, options);
  expect(child.pid).toBe(8100);
  expect(spawn).toHaveBeenCalledWith({ command: "tool", args: ["a b"] }, {
    cwd: "/work", stdio: ["ignore", 1, 2, "pipe", "ipc"], env: { PATH: "/bin", JINI_WATCH_PARENT: "1" },
    detached: true, windowsVerbatimArguments: undefined,
  });
  expect(env).toEqual({ PATH: "/bin" });
  signalProcess.mockImplementation(() => { throw Object.assign(new Error("gone"), { code: "ESRCH" }); });
  emitter.emit("exit", 17, null);
  await expect(child.exited).resolves.toEqual({ code: 17, signal: null });
  await child.stop();
  expect(signalProcess.mock.calls).toEqual([[-8100, 0]]);
});

it("escalates against the group even when the leader exits during grace", async () => {
  vi.useFakeTimers();
  const { options, emitter, signalProcess } = fake();
  const child = launchChild({ command: "server" }, options);
  const stopping = child.stop({ graceMs: 75 });
  const again = child.stop({ graceMs: 1 });
  emitter.emit("exit", null, "SIGTERM");
  await expect(child.exited).resolves.toEqual({ code: null, signal: "SIGTERM" });
  await vi.advanceTimersByTimeAsync(74);
  expect(signalProcess.mock.calls).toEqual([[-8100, "SIGTERM"], [-8100, 0]]);
  await vi.advanceTimersByTimeAsync(1);
  await Promise.all([stopping, again]);
  expect(signalProcess.mock.calls).toEqual([[-8100, "SIGTERM"], [-8100, 0], [-8100, "SIGKILL"]]);
});

it("shares signal handlers and stops all live groups, cancelling timers for empty groups", async () => {
  vi.useFakeTimers();
  const before = QUIT_SIGNALS.map(signal => process.listenerCount(signal));
  const first = fake();
  const second = fake(8101);
  launchChild({ command: "a" }, first.options);
  const counts = QUIT_SIGNALS.map(signal => process.listenerCount(signal));
  expect(counts).toEqual(before.map(count => count + 1));
  launchChild({ command: "b" }, second.options);
  expect(QUIT_SIGNALS.map(signal => process.listenerCount(signal))).toEqual(counts);
  const stopped = stopAll();
  for (const { signalProcess, emitter } of [first, second]) {
    expect(signalProcess.mock.calls).toEqual([[-emitter.pid, "SIGTERM"]]);
    signalProcess.mockImplementation(() => { throw Object.assign(new Error("gone"), { code: "ESRCH" }); });
    emitter.emit("exit", 0, null);
  }
  await stopped;
  expect(vi.getTimerCount()).toBe(0);
  expect(QUIT_SIGNALS.map(signal => process.listenerCount(signal))).toEqual(before);
  await stopAll();
  expect(first.signalProcess.mock.calls).toEqual([[-8100, "SIGTERM"], [-8100, 0]]);
  expect(second.signalProcess.mock.calls).toEqual([[-8101, "SIGTERM"], [-8101, 0]]);
});

it("reports a failed registered stop safely and still stops the other children", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const first = fake();
  const second = fake(8101);
  const stop = vi.fn(async () => undefined);
  const releaseFirst = register(first.spawn({ command: "first", args: [] }, {}), {
    stop: async () => { throw new Error("private process path"); },
    force: vi.fn(),
  });
  const releaseSecond = register(second.spawn({ command: "second", args: [] }, {}), { stop, force: vi.fn() });

  try {
    await stopAll({ graceMs: 75 });
    expect(stop.mock.calls).toEqual([[{ graceMs: 75 }]]);
    expect(warn.mock.calls).toEqual([["Could not stop a registered child", "Error"]]);
  } finally {
    releaseFirst();
    releaseSecond();
  }
});

it("uses the Windows system tree killer before the root can disappear", async () => {
  const { emitter, options, signalProcess } = fake();
  const execFileSync = vi.fn();
  const child = launchChild({ command: "server" }, { ...options, platform: "win32", execFileSync });
  await child.stop();
  expect(execFileSync.mock.calls).toEqual([[win32.join(process.env.SystemRoot ?? process.env.windir ?? "C:\\Windows", "System32", "taskkill.exe"),
    ["/pid", "8100", "/T", "/F"], { stdio: "ignore" }]]);
  expect(signalProcess).not.toHaveBeenCalled();
  emitter.emit("exit", null, "SIGKILL");
  await child.exited;
});

it("leaves user processes alone and limits explicit stop to the direct child", async () => {
  const { emitter, options, spawn, signalProcess } = fake();
  const child = launchChild({ command: "editor", env: {} }, { ...options, detached: "user" });
  expect(spawn.mock.calls[0]![1]).toEqual({ cwd: undefined, detached: true, env: {}, stdio: "ignore", windowsVerbatimArguments: undefined });
  expect(emitter.unref).toHaveBeenCalledOnce();
  await stopAll();
  expect(emitter.kill).not.toHaveBeenCalled();
  await child.stop();
  expect(emitter.kill.mock.calls).toEqual([["SIGTERM"]]);
  expect(signalProcess).not.toHaveBeenCalled();
  emitter.emit("exit", 0, null);
});

it("observes immediate spawn failure without stealing the caller's error event", async () => {
  const { options, emitter, signalProcess } = fake();
  Reflect.deleteProperty(emitter, "pid");
  const error = new Error("ENOENT");
  const child = launchChild({ command: "missing" }, options);
  const listener = vi.fn();
  child.child.once("error", listener);
  emitter.emit("error", error);
  emitter.emit("close", -2, null);
  expect(listener).toHaveBeenCalledWith(error);
  await expect(child.exited).resolves.toEqual({ code: null, signal: null, error });
  await child.stop();
  expect(signalProcess).not.toHaveBeenCalled();
});

it("does not arm a parent watch in a standalone Node process", () => {
  const count = process.listenerCount("disconnect");
  watchParentAndExit();
  expect(process.listenerCount("disconnect")).toBe(count);
});

it("launches without a supervisor or parent IPC when the host opts out", async () => {
  const { options, emitter, spawn, signalProcess } = fake();
  const env = { PATH: "/bin" };
  const child = launchChild({ command: "tool", env }, { ...options, wrapper: "none" });
  expect(spawn.mock.calls[0]).toEqual([{ command: "tool", args: [] }, {
    detached: true, cwd: undefined, env, stdio: "pipe", windowsVerbatimArguments: undefined,
  }]);
  signalProcess.mockImplementation(() => { throw Object.assign(new Error("gone"), { code: "ESRCH" }); });
  emitter.emit("exit", 0, null);
  await expect(child.exited).resolves.toEqual({ code: 0, signal: null });
  expect(signalProcess.mock.calls).toEqual([[-8100, 0]]);
});
