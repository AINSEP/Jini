import { win32 } from "node:path";
import { afterEach, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  spawn: vi.fn(), exec: vi.fn(), invocation: vi.fn(), snapshots: vi.fn(), collect: vi.fn(), stop: vi.fn(), wait: vi.fn(),
  read: vi.fn(), write: vi.fn(), remove: vi.fn(),
}));
vi.mock("node:child_process", async (importOriginal) => ({ ...await importOriginal<object>(), spawn: mocks.spawn }));
// collectProcessTreePids is a pure helper owned by core's runtime contract; the rest of that entry stays real.
// planCommandInvocation is recorded at import: the planner the adapter calls with the host's command shell.
// The collector is recorded through the injected process port.
vi.mock("@jini-ai/core/contracts/runtime", async (importOriginal) => ({ ...await importOriginal<object>(), planCommandInvocation: mocks.invocation }));
vi.mock("../../daemon-registry.js", () => ({ readLiveDaemonRegistryRecord: mocks.read, writeDaemonRegistryRecord: mocks.write, removeDaemonRegistryRecordIfCurrent: mocks.remove }));

import { createNodeDaemonProcessAdapter, createSupervisorRegistry } from "../supervisor-node.js";
import type { SpawnedDaemonProcess } from "../supervisor.js";
import { EventEmitter } from "node:events";
import { writeJsonFileAtomicAsync } from '@jini-ai/platform/fs';
/** The real atomic writer (platform is a test dependency); hosts pass node-adapters' `createAtomicWriterPort` over platform's functions. */
const testWriter = { writeJson: writeJsonFileAtomicAsync };

/** The process control port (recording fakes) and the command shell the adapter now takes from its host. */
const ports = { process: { listProcessSnapshots: mocks.snapshots, collectProcessTreePids: mocks.collect, stopProcesses: mocks.stop, waitForProcessExit: mocks.wait },
  commandShell: { platform: "linux" as const, fallbackComSpec: undefined } };

afterEach(() => { vi.restoreAllMocks(); vi.resetAllMocks(); });

test("native child events and signals are translated into object ports", () => {
  const emitter = new EventEmitter();
  const child = Object.assign(emitter, { pid: 42 as number | undefined, kill: vi.fn().mockReturnValue(true) });
  mocks.spawn.mockReturnValue(child);
  mocks.invocation.mockReturnValue({ command: "node", args: [] });
  const port = createNodeDaemonProcessAdapter({ ...ports, command: "node", args: [], cwd: "/host", env: {},
    registry: createSupervisorRegistry({ writer: testWriter, registryPath: "/host/daemon.json" }),
  }).spawnDaemonProcess();
  const exited = vi.fn(); const errored = vi.fn();
  port.on({ event: "exit", listener: exited });
  port.on({ event: "error", listener: errored });
  const error = new Error("failed launch");
  emitter.emit("exit", 7, "SIGTERM"); emitter.emit("error", error);
  expect(exited).toHaveBeenCalledWith({ code: 7, signal: "SIGTERM" });
  expect(errored).toHaveBeenCalledWith({ error });
  expect(port.kill({}, { signal: "SIGTERM" })).toBe(true);
  expect(child.kill).toHaveBeenCalledWith("SIGTERM");
  expect(port.kill({})).toBe(true);
  expect(child.kill).toHaveBeenLastCalledWith(undefined);
  expect(port.pid).toBe(42); child.pid = undefined; expect(port.pid).toBeUndefined();
});

test("registry adapter delegates atomic write, live discovery and ownership-guarded removal", async () => {
  const registry = createSupervisorRegistry({ writer: testWriter, registryPath: "/host/daemon.json" });
  const record = { pid: 42, url: "http://localhost:9000", host: "localhost", port: 9000, startedAt: "2026-01-01T00:00:00Z" };
  mocks.read.mockResolvedValue(record); mocks.write.mockResolvedValue(undefined); mocks.remove.mockResolvedValue(undefined);
  expect(await registry.readLive()).toEqual(record);
  await registry.write({ record }); await registry.removeIfCurrent({ pid: 42 });
  expect(mocks.read).toHaveBeenCalledWith({ registryPath: "/host/daemon.json" });
  expect(mocks.write).toHaveBeenCalledWith({ registryPath: "/host/daemon.json", record, writer: testWriter });
  expect(mocks.remove).toHaveBeenCalledWith({ registryPath: "/host/daemon.json", pid: 42 });
});

test("process launch uses platform quoting, detached groups and parent output relays", () => {
  const child = { stdout: { pipe: vi.fn() }, stderr: { resume: vi.fn() } };
  mocks.spawn.mockReturnValue(child);
  mocks.invocation.mockReturnValue({ command: "quoted-command", args: ["quoted"], windowsVerbatimArguments: true });
  const stdout = { write: vi.fn() } as unknown as import("node:stream").Writable;
  const registry = createSupervisorRegistry({ writer: testWriter, registryPath: "/host/daemon.json" });
  const adapter = createNodeDaemonProcessAdapter({ ...ports, command: "host-command", args: ["host-arg"], cwd: "/host", env: { HOST_ENV: "1" }, registry }, { stdout });
  const processPort = adapter.spawnDaemonProcess();
  expect(processPort).not.toBe(child);
  expect(processPort.pid).toBeUndefined();
  expect(mocks.invocation).toHaveBeenCalledWith({ command: "host-command", platform: "linux", env: { HOST_ENV: "1" } },
    { args: ["host-arg"], fallbackComSpec: undefined });
  expect(mocks.spawn).toHaveBeenCalledWith("quoted-command", ["quoted"], {
    cwd: "/host", env: { HOST_ENV: "1" }, detached: true, windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"], windowsVerbatimArguments: true,
  });
  expect(child.stdout.pipe).toHaveBeenCalledWith(stdout, { end: false }); expect(child.stderr.resume).toHaveBeenCalledOnce();
});

test("POSIX termination signals the group and reuses platform descendant escalation", async () => {
  const kill = vi.spyOn(process, "kill").mockReturnValue(true);
  const child: SpawnedDaemonProcess = { pid: 42, on: vi.fn(), kill: vi.fn() };
  const registry = createSupervisorRegistry({ writer: testWriter, registryPath: "/host/daemon.json" });
  mocks.snapshots.mockResolvedValue([{ pid: 43, ppid: 42, command: "worker" }]);
  mocks.collect.mockReturnValue([43, 42]); mocks.stop.mockResolvedValue({ remainingPids: [] }); mocks.remove.mockResolvedValue(undefined);
  await createNodeDaemonProcessAdapter({ ...ports, command: "node", args: [], cwd: "/host", env: {}, registry }, { platform: "linux" }).terminateProcess({ child });
  expect(kill).toHaveBeenCalledWith(-42, "SIGTERM");
  expect(mocks.collect).toHaveBeenCalledWith({ processes: [{ pid: 43, ppid: 42, command: "worker" }], rootPids: [42] });
  expect(mocks.stop).toHaveBeenCalledWith({ pids: [43, 42] }); expect(mocks.remove).toHaveBeenCalledWith({ registryPath: "/host/daemon.json", pid: 42 });
});

test("Windows termination uses platform tree stopping without a POSIX group signal", async () => {
  const kill = vi.spyOn(process, "kill").mockReturnValue(true);
  const child: SpawnedDaemonProcess = { pid: 42, on: vi.fn(), kill: vi.fn() };
  const registry = createSupervisorRegistry({ writer: testWriter, registryPath: "/host/daemon.json" });
  mocks.snapshots.mockResolvedValue([]); mocks.collect.mockReturnValue([42]); mocks.stop.mockResolvedValue({ remainingPids: [] }); mocks.remove.mockResolvedValue(undefined);
  await createNodeDaemonProcessAdapter({ ...ports, command: "node", args: [], cwd: "/host", env: {}, registry }, { platform: "win32", execFileSync: mocks.exec }).terminateProcess({ child });
  expect(kill).not.toHaveBeenCalled(); expect(mocks.stop).toHaveBeenCalledWith({ pids: [42] });
  expect(mocks.exec).toHaveBeenCalledWith(win32.join(process.env.SystemRoot ?? process.env.windir ?? "C:\\Windows", "System32", "taskkill.exe"), ["/pid", "42", "/T", "/F"], { stdio: "ignore" });
});

test("failed group signalling falls back to the direct child; survivors retain their registry", async () => {
  vi.spyOn(process, "kill").mockImplementation(() => { throw new Error("not a group"); });
  const child: SpawnedDaemonProcess = { pid: 42, on: vi.fn(), kill: vi.fn().mockReturnValue(true) };
  const registry = createSupervisorRegistry({ writer: testWriter, registryPath: "/host/daemon.json" });
  mocks.snapshots.mockResolvedValue([]); mocks.collect.mockReturnValue([42]); mocks.stop.mockResolvedValue({ remainingPids: [42] });
  await expect(createNodeDaemonProcessAdapter({ ...ports, command: "node", args: [], cwd: "/host", env: {}, registry }, { platform: "linux" }).terminateProcess({ child })).rejects.toThrow("daemon processes still running: 42");
  expect(child.kill).toHaveBeenCalledWith({}, { signal: "SIGTERM" }); expect(mocks.remove).not.toHaveBeenCalled();
});

test("tree signalling happens synchronously before snapshot and registry cleanup await", async () => {
  const kill = vi.spyOn(process, "kill").mockReturnValue(true);
  let complete!: (value: unknown[]) => void;
  mocks.snapshots.mockReturnValue(new Promise((resolve) => { complete = resolve; }));
  mocks.collect.mockReturnValue([42]); mocks.stop.mockResolvedValue({ remainingPids: [] }); mocks.remove.mockResolvedValue(undefined);
  const child: SpawnedDaemonProcess = { pid: 42, on: vi.fn(), kill: vi.fn() };
  const registry = createSupervisorRegistry({ writer: testWriter, registryPath: "/host/daemon.json" });
  const pending = createNodeDaemonProcessAdapter({ ...ports, command: "node", args: [], cwd: "/host", env: {}, registry }, { platform: "linux" }).terminateProcess({ child });
  expect(kill).toHaveBeenCalledWith(-42, "SIGTERM"); expect(mocks.remove).not.toHaveBeenCalled();
  complete([]); await pending;
  expect(mocks.remove).toHaveBeenCalledWith({ registryPath: "/host/daemon.json", pid: 42 });
});

// R11b-1 T4: platform's builder fell back to the process's own ComSpec when the built env had none;
// the host now states that fallback (and the platform) in its command shell, and both reach the planner.
test("the planner gets the host's platform, the built env and the host's ComSpec fallback", () => {
  mocks.spawn.mockReturnValue({ stdout: null, stderr: null });
  mocks.invocation.mockReturnValue({ command: "planned", args: [] });
  const registry = createSupervisorRegistry({ writer: testWriter, registryPath: "/host/daemon.json" });
  createNodeDaemonProcessAdapter({ ...ports, commandShell: { platform: "win32", fallbackComSpec: "C:\\fake\\cmd.exe" },
    command: "tool.cmd", args: ["a"], cwd: "/host", env: { PATH: "/bin" }, registry }).spawnDaemonProcess();
  expect(mocks.invocation).toHaveBeenCalledWith({ command: "tool.cmd", platform: "win32", env: { PATH: "/bin" } },
    { args: ["a"], fallbackComSpec: "C:\\fake\\cmd.exe" });
});

test("Windows termination waits on the port with the spawned pid before forcing the tree", async () => {
  const child: SpawnedDaemonProcess = { pid: 42, on: vi.fn(), kill: vi.fn(), closeStdin: vi.fn() };
  const registry = createSupervisorRegistry({ writer: testWriter, registryPath: "/host/daemon.json" });
  mocks.wait.mockResolvedValue(true); mocks.snapshots.mockResolvedValue([]); mocks.collect.mockReturnValue([42]);
  mocks.stop.mockResolvedValue({ remainingPids: [] }); mocks.remove.mockResolvedValue(undefined);
  await createNodeDaemonProcessAdapter({ ...ports, command: "node", args: [], cwd: "/host", env: {}, registry }, { platform: "win32", execFileSync: mocks.exec }).terminateProcess({ child });
  expect(mocks.wait).toHaveBeenCalledWith({ pid: 42 }); expect(mocks.exec).not.toHaveBeenCalled();
  expect(mocks.stop).toHaveBeenCalledWith({ pids: [42] });
});
