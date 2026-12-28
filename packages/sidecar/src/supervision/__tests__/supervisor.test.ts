import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createRecordingReporter } from "@jini-ai/core/errors/testing";
import type { ErrorReporter } from "@jini-ai/core/errors/reporter";
import type { MonitoringSymptomCounter } from "@jini-ai/core/contracts/observability-module";
import { test } from "vitest";
import { createRespawnPolicy } from "../respawn-policy.js";
import { createDaemonSupervisor } from "../supervisor.js";
import type { DaemonSupervisorRequired, SpawnedDaemonProcess, SupervisorEvent } from "../supervisor.js";

// Generalized from the original supervisor tests: in-memory readiness and deterministic timers.
function harness({ maxFailures = 5, quiet = false, terminate, launchFailures = [], cooldownMs = 30, parkedExitCodes, reporter, monitoring }: {
  monitoring?: MonitoringSymptomCounter;
  reporter?: Pick<ErrorReporter, "record">;
  maxFailures?: number; quiet?: boolean; cooldownMs?: number;
  parkedExitCodes?: readonly number[];
  terminate?: (input: { child: SpawnedDaemonProcess }) => void | Promise<void>;
  /** Values the next launches throw, in order, before launches start succeeding. */
  launchFailures?: unknown[];
} = {}) {
  let time = 0;
  let failure: string | undefined;
  const events: SupervisorEvent[] = [];
  const tasks = new Set<() => void>();
  const children: { child: SpawnedDaemonProcess; emitter: EventEmitter; killed: boolean }[] = [];
  const supervisor = createDaemonSupervisor({
    now: () => time,
    policy: createRespawnPolicy({ now: () => time }, { backoffScheduleMs: [5], crashLoopMaxFailures: maxFailures }),
    scheduler: { schedule: ({ run }) => { tasks.add(run); return () => { tasks.delete(run); }; } },
    spawnDaemonProcess: () => {
      if (launchFailures.length > 0) throw launchFailures.shift();
      const emitter = new EventEmitter();
      const item = { emitter, killed: false, child: undefined as unknown as SpawnedDaemonProcess };
      item.child = { on: (input) => {
        if (input.event === "exit") emitter.on("exit", (code, signal) => input.listener({ code, signal }));
        else emitter.on("error", (error) => input.listener({ error }));
      }, kill: () => { item.killed = true; return true; } };
      children.push(item);
      return item.child;
    },
    terminateProcess: terminate ?? (({ child }) => { child.kill({}, { signal: "SIGTERM" }); }),
    classifyExit: ({ code, signal }) => ({ isPortConflict: code === 9, reason: `exit ${code}/${signal ?? "none"}` }),
    failureReporter: { clear: () => { failure = undefined; }, record: ({ reason }) => { failure = reason; } },
    logger: { emit: (event) => { events.push(event); } },
  }, { onDemandCooldownMs: cooldownMs, quietRoutineLifecycle: quiet, reporter, ...(monitoring === undefined ? {} : { monitoring }), ...(parkedExitCodes === undefined ? {} : { parkedExitCodes }) });
  return { supervisor, children, tasks, events, advance: (ms: number) => { time += ms; }, failure: () => failure,
    retry: () => { for (const run of [...tasks]) { tasks.delete(run); run(); } } };
}

test("park exit records parked without respawn or failure", () => {
  const h = harness({ parkedExitCodes: [42, 9] });
  assert.equal(h.supervisor.getState(), "stopped");
  h.supervisor.start();
  assert.equal(h.supervisor.getState(), "running");
  h.children[0]!.emitter.emit("exit", 9, null);
  assert.equal(h.supervisor.getState(), "parked", "park recognition precedes port-conflict classification");
  assert.equal(h.failure(), undefined);
  assert.equal(h.events.filter(event => event.type === "failure").length, 0);
  assert.equal(h.tasks.size, 0);
  h.retry(); h.supervisor.start();
  assert.equal(h.children.length, 1, "routine start cannot undo an intentional park");
});

test("ensureStarted wakes parked immediately inside the crash cooldown", () => {
  const h = harness({ parkedExitCodes: [42] });
  assert.deepEqual(h.supervisor.ensureStarted(), { ok: true });
  h.children[0]!.emitter.emit("exit", 42, null);
  assert.equal(h.supervisor.getState(), "parked");
  assert.deepEqual(h.supervisor.ensureStarted(), { ok: true });
  assert.equal(h.children.length, 2, "demand wakes without advancing the clock");
  assert.equal(h.supervisor.getState(), "running");
});

test("concurrent wake requests spawn once", async () => {
  const h = harness({ parkedExitCodes: [42] });
  h.supervisor.ensureStarted(); h.children[0]!.emitter.emit("exit", 42, null);
  const outcomes = await Promise.all(Array.from({ length: 10 }, () => Promise.resolve().then(() => h.supervisor.ensureStarted())));
  assert.deepEqual(outcomes, Array.from({ length: 10 }, () => ({ ok: true })));
  assert.equal(h.children.length, 2);
  assert.equal(h.tasks.size, 0);
});

test("crash after wake still follows the existing retry policy", () => {
  const h = harness({ maxFailures: 3, parkedExitCodes: [42] });
  h.supervisor.ensureStarted(); h.children[0]!.emitter.emit("exit", 1, null); h.retry();
  h.children[1]!.emitter.emit("exit", 42, null);
  h.supervisor.ensureStarted();
  h.children[2]!.emitter.emit("exit", 1, null);
  assert.equal(h.tasks.size, 1, "a post-wake crash still schedules backoff");
  h.supervisor.ensureStarted();
  assert.equal(h.children.length, 3, "demand cannot accelerate crash backoff");
  h.retry(); h.children[3]!.emitter.emit("exit", 1, null);
  assert.equal(h.tasks.size, 0);
  assert.equal(h.failure(), "gave up after 3 attempts in 60s: exit 1/none", "parking and waking neither charge nor reset the failure budget");
  assert.deepEqual(h.supervisor.ensureStarted(), { ok: false, reason: "cooling down before trying again" });
});

test("shutdown racing park cannot resurrect a child", () => {
  for (const parkFirst of [true, false]) {
    const h = harness({ parkedExitCodes: [42] });
    h.supervisor.ensureStarted();
    if (parkFirst) h.children[0]!.emitter.emit("exit", 42, null);
    h.supervisor.shutdown();
    if (!parkFirst) h.children[0]!.emitter.emit("exit", 42, null);
    h.retry(); h.supervisor.start();
    assert.deepEqual(h.supervisor.ensureStarted(), { ok: false, reason: "shutting down" });
    assert.deepEqual(h.supervisor.restart(), { ok: false, reason: "shutting down" });
    assert.equal(h.supervisor.getState(), "shutting-down");
    assert.equal(h.children.length, 1);
    assert.equal(h.tasks.size, 0);
  }
});

test("unconfigured park codes and signal-only exits retain crash recovery", () => {
  const unconfigured = harness(); unconfigured.supervisor.start();
  unconfigured.children[0]!.emitter.emit("exit", 42, null);
  assert.equal(unconfigured.tasks.size, 1);
  const signalled = harness({ parkedExitCodes: [42] }); signalled.supervisor.start();
  signalled.children[0]!.emitter.emit("exit", null, "SIGTERM");
  assert.equal(signalled.tasks.size, 1, "signals alone cannot indicate a park on any platform");
});

test("unexpected exits retry, deliberate shutdown cancels retries and refuses rearming", () => {
  const h = harness();
  h.supervisor.start();
  h.children[0]!.emitter.emit("exit", 1, null);
  assert.equal(h.tasks.size, 1);
  h.retry();
  assert.equal(h.children.length, 2);
  assert.equal(h.failure(), undefined);
  h.supervisor.shutdown();
  assert.equal(h.children[1]!.killed, true);
  h.children[1]!.emitter.emit("exit", 0, "SIGTERM");
  h.retry();
  assert.equal(h.children.length, 2);
  assert.deepEqual(h.supervisor.restart(), { ok: false, reason: "shutting down" });
  assert.deepEqual(h.supervisor.ensureStarted(), { ok: false, reason: "shutting down" });
});

test("crash-loop and port-conflict caps report distinct reasons; manual restart rearms", () => {
  const h = harness({ maxFailures: 2 });
  h.supervisor.start();
  h.children[0]!.emitter.emit("exit", 1, null); h.retry();
  h.children[1]!.emitter.emit("exit", 1, null);
  assert.equal(h.tasks.size, 0);
  assert.equal(h.failure(), "gave up after 2 attempts in 60s: exit 1/none");
  assert.deepEqual(h.supervisor.restart(), { ok: true });
  assert.equal(h.children.length, 3);
  const p = harness({ maxFailures: 10 }); p.supervisor.start();
  for (let i = 0; i < 3; i++) { p.children[i]!.emitter.emit("exit", 9, null); p.retry(); }
  assert.equal(p.failure(), "gave up after 3 consecutive port conflicts: exit 9/none");
});

test("restart waits for actual exit and concurrent restarts spawn only one replacement", () => {
  const h = harness(); h.supervisor.start();
  h.supervisor.restart(); h.supervisor.restart();
  assert.equal(h.children.length, 1);
  assert.equal(h.children[0]!.killed, true);
  h.children[0]!.emitter.emit("exit", 0, "SIGTERM");
  assert.equal(h.children.length, 2);
  assert.equal(h.tasks.size, 0);
});

test("shutdown while a restart waits for exit never resurrects the child", () => {
  const h = harness(); h.supervisor.start(); h.supervisor.restart(); h.supervisor.shutdown();
  h.children[0]!.emitter.emit("exit", 0, "SIGTERM"); h.retry(); h.supervisor.start();
  assert.equal(h.children.length, 1);
});

test("spawn-level errors do not retry automatically; on-demand recovery obeys cooldown", () => {
  const h = harness(); h.supervisor.start();
  h.children[0]!.emitter.emit("error", new Error("missing command"));
  assert.equal(h.failure(), "failed to start daemon");
  assert.equal(h.tasks.size, 0);
  assert.deepEqual(h.supervisor.ensureStarted(), { ok: true });
  assert.equal(h.children.length, 2);
  h.children[1]!.emitter.emit("error", new Error("still missing"));
  assert.deepEqual(h.supervisor.ensureStarted(), { ok: false, reason: "cooling down before trying again" });
  h.advance(30);
  assert.deepEqual(h.supervisor.ensureStarted(), { ok: true });
  assert.equal(h.children.length, 3);
});

test("on-demand start is single-flight and never accelerates a scheduled retry", () => {
  const h = harness(); h.supervisor.start(); h.supervisor.start(); h.supervisor.ensureStarted();
  assert.equal(h.children.length, 1);
  h.children[0]!.emitter.emit("exit", 1, null);
  h.supervisor.ensureStarted();
  assert.equal(h.children.length, 1); assert.equal(h.tasks.size, 1);
});

test("quiet mode hides routine events and keeps failures and respawns", () => {
  const h = harness({ quiet: true }); h.supervisor.start();
  // Check emptiness without narrowing the array to never[]; later lifecycle callbacks append events.
  assert.equal(h.events.length, 0);
  h.children[0]!.emitter.emit("exit", 1, null); h.retry();
  assert.deepEqual(h.events.map((e) => e.type), ["exit", "failure", "spawn"]);
  h.supervisor.shutdown(); h.children[1]!.emitter.emit("exit", 0, "SIGTERM");
  assert.deepEqual(h.events.map((e) => e.type), ["exit", "failure", "spawn"]);
});

test("late events from an old process cannot fail its replacement", () => {
  const h = harness(); h.supervisor.start(); h.supervisor.restart();
  h.children[0]!.emitter.emit("exit", 0, "SIGTERM");
  h.children[0]!.emitter.emit("error", new Error("stale"));
  h.children[0]!.emitter.emit("exit", 1, null);
  assert.equal(h.children.length, 2); assert.equal(h.tasks.size, 0); assert.equal(h.failure(), undefined);
});

test("replacement waits for descendant teardown even when the immediate child exits first", async () => {
  let complete!: () => void;
  const h = harness({ terminate: () => new Promise<void>((resolve) => { complete = resolve; }) });
  h.supervisor.start(); h.supervisor.restart();
  h.children[0]!.emitter.emit("exit", 0, "SIGTERM");
  h.supervisor.ensureStarted(); h.supervisor.restart();
  assert.equal(h.children.length, 1);
  complete(); await Promise.resolve();
  assert.equal(h.children.length, 2);
});

test("shutdown cancels a replacement waiting for async tree teardown", async () => {
  let complete!: () => void;
  const h = harness({ terminate: () => new Promise<void>((resolve) => { complete = resolve; }) });
  h.supervisor.start(); h.supervisor.restart();
  h.children[0]!.emitter.emit("exit", 0, "SIGTERM"); h.supervisor.shutdown();
  complete(); await Promise.resolve();
  assert.equal(h.children.length, 1);
});

test("a launch that throws is reported with a fixed reason, publishes no child and is retried only on demand", () => {
  const h = harness({ launchFailures: [new Error("spawn EACCES"), "launcher unavailable"] });
  h.supervisor.start();
  assert.equal(h.failure(), "failed to start daemon");
  assert.equal(h.children.length, 0);
  assert.equal(h.tasks.size, 0, "a broken launch is not put on the crash backoff");
  assert.deepEqual(h.supervisor.ensureStarted(), { ok: true });
  assert.equal(h.failure(), "failed to start daemon", "a non-Error throw still uses fixed lifecycle copy");
  h.advance(30);
  assert.deepEqual(h.supervisor.ensureStarted(), { ok: true });
  assert.equal(h.children.length, 1);
  assert.equal(h.failure(), undefined);
});

test("a stop that throws or rejects is reported and leaves the old child in place instead of replacing it", async () => {
  const sync = harness({ terminate: () => { throw new Error("EPERM"); } });
  sync.supervisor.start(); sync.supervisor.restart();
  assert.equal(sync.failure(), "failed to stop daemon");
  sync.children[0]!.emitter.emit("exit", 0, "SIGTERM");
  assert.equal(sync.children.length, 1, "a failed stop cancels the pending replacement");

  let rejectStop!: (error: unknown) => void;
  const async = harness({ terminate: () => new Promise<void>((_resolve, reject) => { rejectStop = reject; }) });
  async.supervisor.start(); async.supervisor.restart();
  rejectStop("tree still running");
  await Promise.resolve();
  assert.equal(async.failure(), "failed to stop daemon");
});

test("P28: a later crash still respawns after a restart fails to terminate the child", async () => {
  const h = harness({ terminate: async () => { throw new Error("EPERM"); } });
  try {
    h.supervisor.start();
    assert.deepEqual(h.supervisor.restart(), { ok: true });
    await Promise.resolve();
    assert.equal(h.failure(), "failed to stop daemon");
    assert.equal(h.children.length, 1);
    assert.equal(h.tasks.size, 0);

    h.children[0]!.emitter.emit("exit", 1, null);
    assert.equal(h.tasks.size, 1, "a crash after failed termination must schedule automatic recovery");
    h.retry();
    assert.equal(h.children.length, 2);
    assert.equal(h.failure(), undefined);
  } finally {
    h.supervisor.shutdown();
    await Promise.resolve();
  }
});

test("shutdown before start and a repeated shutdown are both no-ops beyond the latch", () => {
  const h = harness();
  h.supervisor.shutdown();
  h.supervisor.shutdown();
  h.supervisor.start();
  assert.equal(h.children.length, 0);
  assert.deepEqual(h.supervisor.restart(), { ok: false, reason: "shutting down" });
});

test("the on-demand cooldown must be finite and non-negative", () => {
  for (const onDemandCooldownMs of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => harness({ cooldownMs: onDemandCooldownMs }), { name: "RangeError", message: "onDemandCooldownMs must be finite and non-negative" });
  }
});

test("restart or shutdown while a crash retry is scheduled cancels that retry", () => {
  const r = harness(); r.supervisor.start();
  r.children[0]!.emitter.emit("exit", 1, null);
  assert.equal(r.tasks.size, 1);
  assert.deepEqual(r.supervisor.restart(), { ok: true });
  assert.equal(r.tasks.size, 0, "the backoff task is withdrawn");
  assert.equal(r.children.length, 2, "restart replaces the exited child immediately");

  const s = harness(); s.supervisor.start();
  s.children[0]!.emitter.emit("exit", 1, null);
  s.supervisor.shutdown();
  assert.equal(s.tasks.size, 0);
  assert.equal(s.children.length, 1);
});

function readyHarness({ probe, parkedExitCodes, monitoring, liveness }: {
  probe?: (input: { pid: number }) => Promise<boolean>;
  parkedExitCodes?: readonly number[];
  monitoring?: MonitoringSymptomCounter;
  liveness?: DaemonSupervisorRequired['liveness'];
} = {}) {
  let now = 0;
  let readyPid: number | undefined;
  const tasks = new Map<() => void, number>();
  const children: { pid: number; events: EventEmitter }[] = [];
  const supervisor = createDaemonSupervisor({
    now: () => now,
    policy: createRespawnPolicy({ now: () => now }, { backoffScheduleMs: [5] }),
    scheduler: { schedule: ({ run, delayMs }) => { tasks.set(run, now + delayMs); return () => { tasks.delete(run); }; } },
    spawnDaemonProcess: () => {
      const child = { pid: children.length + 100, events: new EventEmitter() };
      children.push(child);
      return { pid: child.pid, kill: () => true, on(input) {
        if (input.event === "exit") child.events.on("exit", (code = 1) => input.listener({ code, signal: null }));
      } };
    },
    terminateProcess: () => undefined,
    classifyExit: () => ({ isPortConflict: false, reason: "crashed" }),
    failureReporter: { clear() {}, record() {} }, logger: { emit() {} },
    readiness: { isReady: async ({ pid }) => probe ? probe({ pid }) : pid === readyPid },
    ...(liveness === undefined ? {} : { liveness }),
  }, { ...(parkedExitCodes === undefined ? {} : { parkedExitCodes }), ...(monitoring === undefined ? {} : { monitoring }) });
  return { supervisor, children, tasks, ready: (pid: number) => { readyPid = pid; },
    async tick(ms = 250) {
      // Drain readiness continuations before moving the fake clock, as the real event loop
      // does between timer turns. Otherwise the initial poll is scheduled after this tick.
      await Promise.resolve(); await Promise.resolve();
      now += ms;
      for (const [run, due] of [...tasks]) { if (due <= now) { tasks.delete(run); run(); } }
      await Promise.resolve(); await Promise.resolve();
    },
  };
}

test("park cancels readiness polling until fresh demand", async () => {
  let reads = 0;
  const h = readyHarness({ parkedExitCodes: [42], probe: async () => { reads += 1; return false; } });
  const pending = h.supervisor.ensureReady({}, {});
  const rejected = assert.rejects(pending, /daemon parked/);
  await Promise.resolve();
  h.children[0]!.events.emit("exit", 42);
  await rejected;
  assert.equal(h.supervisor.getState(), "parked");
  assert.equal(h.tasks.size, 0, "both discovery polling and the request deadline are withdrawn");
  const before = reads; await h.tick(60_000);
  assert.equal(reads, before);
  assert.equal(h.children.length, 1);
  assert.equal(h.supervisor.isReady(), false);
});

test("demand racing a parking child waits for exit and starts one replacement", async () => {
  const h = readyHarness({ parkedExitCodes: [42] });
  h.ready(100);
  await h.supervisor.ensureReady({}, {});
  h.supervisor.markParking({ pid: 100 }, {});
  assert.equal(h.supervisor.isReady(), false);
  const first = h.supervisor.ensureReady({}, {});
  assert.equal(h.supervisor.ensureReady({}, {}), first);
  assert.equal(h.children.length, 1, "the retiring child's socket is still owned");
  h.children[0]!.events.emit("exit", 42);
  assert.equal(h.children.length, 2);
  h.ready(101); await h.tick(); await first;
  assert.equal(h.supervisor.isReady(), true);
  h.supervisor.shutdown();
});

test("a delayed park refusal from the previous child cannot fence its replacement", async () => {
  const h = readyHarness({ parkedExitCodes: [42] });
  h.ready(100); await h.supervisor.ensureReady({}, {});
  h.children[0]!.events.emit("exit", 42);
  h.ready(101); await h.supervisor.ensureReady({}, {});
  h.supervisor.markParking({ pid: 100 }, {});
  assert.equal(h.supervisor.isReady(), true);
  assert.equal(h.children.length, 2);
  h.supervisor.shutdown();
});

test("demand already discovering a parking child carries over to its replacement", async () => {
  const h = readyHarness({ parkedExitCodes: [42] });
  const first = h.supervisor.ensureReady({}, {});
  h.supervisor.markParking({ pid: 100 }, {});
  const second = h.supervisor.ensureReady({}, {});
  h.children[0]!.events.emit("exit", 42);
  assert.equal(h.children.length, 2);
  h.ready(101); await h.tick(); await Promise.all([first, second]);
  h.supervisor.shutdown();
});

test("a fresh wake owns readiness even when parked discovery completes late", async () => {
  let complete!: (ready: boolean) => void;
  const oldRead = new Promise<boolean>(resolve => { complete = resolve; });
  let replacementReady = false;
  const h = readyHarness({ parkedExitCodes: [42], probe: ({ pid }) => pid === 100 ? oldRead : Promise.resolve(replacementReady) });
  try {
    const first = h.supervisor.ensureReady({}, {});
    const rejected = assert.rejects(first, /daemon parked/);
    h.children[0]!.events.emit("exit", 42);
    const second = h.supervisor.ensureReady({}, {});
    assert.notEqual(second, first, "a new demand must not inherit the cancelled parked waiter");
    await rejected;
    assert.equal(h.supervisor.ensureReady({}, {}), second, "old promise cleanup cannot clear the new single flight");
    complete(true); await h.tick();
    assert.equal(h.supervisor.isReady(), false, "the parked child's discovery cannot ready its replacement");
    replacementReady = true; await h.tick(); await second;
    assert.equal(h.supervisor.isReady(), true);
    assert.equal(h.children.length, 2);
  } finally { h.supervisor.shutdown(); }
});

test("ensureReady: concurrent cold demands spawn once and wait for current-child discovery", async () => {
  const h = readyHarness();
  const first = h.supervisor.ensureReady({}, {});
  assert.equal(h.supervisor.ensureReady({}, {}), first);
  assert.equal(h.children.length, 1);
  let resolved = false;
  void first.then(() => { resolved = true; });
  h.ready(99); await h.tick();
  assert.equal(resolved, false, "another PID cannot establish readiness");
  h.ready(100); await h.tick(); await first;
  assert.equal(h.supervisor.isReady(), true);
});

test("ensureReady rides through scheduled backoff without tripping the on-demand cooldown", async () => {
  const h = readyHarness();
  const pending = h.supervisor.ensureReady({}, {});
  await Promise.resolve();
  h.children[0]!.events.emit("exit");
  await h.tick();
  assert.equal(h.children.length, 2);
  h.ready(101); await h.tick(); await pending;
  assert.equal(h.supervisor.isReady(), true);
});

test("automatic replacement resumes readiness discovery without another demand", async () => {
  const reads: number[] = [];
  const h = readyHarness({ probe: async ({ pid }) => { reads.push(pid); return true; } });
  try {
    assert.equal(h.children.length, 0, "construction remains cold");
    await h.supervisor.ensureReady({}, {});
    h.children[0]!.events.emit("exit");
    await h.tick(5);
    await h.tick(0);
    assert.equal(h.children.length, 2);
    assert.ok(reads.includes(101), "the replacement is monitored without caller traffic");
    assert.equal(h.supervisor.isReady(), true);
  } finally { h.supervisor.shutdown(); }
});

test("an unready replacement polls once per interval and shutdown cancels its monitor", async () => {
  const reads: number[] = [];
  const h = readyHarness({ probe: async ({ pid }) => { reads.push(pid); return pid === 100; } });
  try {
    await h.supervisor.ensureReady({}, {});
    h.children[0]!.events.emit("exit");
    await h.tick(5);
    assert.deepEqual(reads, [100, 101], "replacement discovery starts immediately");
    assert.equal(h.supervisor.isReady(), false);
    await h.tick(249);
    assert.deepEqual(reads, [100, 101]);
    await h.tick(1);
    assert.deepEqual(reads, [100, 101, 101]);
    h.supervisor.shutdown();
    await h.tick(60_000);
    assert.deepEqual(reads, [100, 101, 101], "shutdown stops background I/O");
    assert.equal(h.tasks.size, 0);
  } finally { h.supervisor.shutdown(); }
});

test("a replacement can become ready later without another demand, then park without polling", async () => {
  const h = readyHarness({ parkedExitCodes: [42] });
  try {
    h.ready(100); await h.supervisor.ensureReady({}, {});
    h.children[0]!.events.emit("exit"); await h.tick(5);
    assert.equal(h.supervisor.isReady(), false);
    h.ready(101); await h.tick();
    assert.equal(h.supervisor.isReady(), true);
    h.children[1]!.events.emit("exit", 42); await h.tick(60_000);
    assert.equal(h.children.length, 2);
    assert.equal(h.tasks.size, 0);
  } finally { h.supervisor.shutdown(); }
});

test("ensureReady times out at 30 seconds while discovery remains unready", async () => {
  const h = readyHarness();
  const pending = h.supervisor.ensureReady({}, {});
  const rejected = assert.rejects(pending, /readiness timed out/);
  await h.tick(30_000); await rejected;
  assert.equal(h.supervisor.isReady(), false);
});

test("a slow daemon becomes ready in the background after the request deadline without another demand or respawn", async () => {
  const h = readyHarness();
  try {
    const pending = h.supervisor.ensureReady({}, {});
    const rejected = assert.rejects(pending, /readiness timed out/);
    await h.tick(30_000); await rejected;
    assert.equal(h.supervisor.isReady(), false);
    h.ready(100);
    await h.tick();
    assert.equal(h.supervisor.isReady(), true, "a timed-out request must not stop discovery of the still-live daemon");
    assert.equal(h.children.length, 1, "load is not a reason to replace a healthy process");
    await h.supervisor.ensureReady({}, {});
  } finally { h.supervisor.shutdown(); }
});

test("shutdown cancels background readiness after a timed-out request", async () => {
  let reads = 0;
  const h = readyHarness({ probe: async () => { reads += 1; return false; } });
  const pending = h.supervisor.ensureReady({}, {});
  const rejected = assert.rejects(pending, /readiness timed out/);
  await h.tick(30_000); await rejected;
  h.supervisor.shutdown();
  const before = reads;
  await h.tick(60_000);
  assert.equal(reads, before);
  assert.equal(h.supervisor.isReady(), false);
});

test("a second demand after timeout shares an outstanding slow discovery read", async () => {
  let reads = 0;
  let complete!: (ready: boolean) => void;
  const discovery = new Promise<boolean>(resolve => { complete = resolve; });
  const h = readyHarness({ probe: () => { reads += 1; return discovery; } });
  try {
    const first = h.supervisor.ensureReady({}, {});
    const rejected = assert.rejects(first, /readiness timed out/);
    await h.tick(30_000); await rejected;
    const second = h.supervisor.ensureReady({}, {});
    assert.equal(reads, 1, "new demand must not start overlapping discovery I/O");
    complete(true); await second;
    assert.equal(h.supervisor.isReady(), true);
    assert.equal(h.children.length, 1);
  } finally { h.supervisor.shutdown(); }
});

test("ensureReady: a caller abort does not cancel another waiter; shutdown prevents resurrection", async () => {
  const h = readyHarness();
  const controller = new AbortController();
  const cancelled = h.supervisor.ensureReady({}, { signal: controller.signal });
  const pending = h.supervisor.ensureReady({}, {});
  const aborted = assert.rejects(cancelled, { name: "AbortError" });
  controller.abort(); await aborted;
  const stopped = assert.rejects(pending, /shutting down/);
  h.supervisor.shutdown(); await h.tick(); await stopped;
  assert.equal(h.children.length, 1);
});


test("ensureReady rejects a stale discovery result that completes after child replacement", async () => {
  let finishOldRead!: (ready: boolean) => void;
  const oldRead = new Promise<boolean>((resolve) => { finishOldRead = resolve; });
  let replacementReady = false;
  const h = readyHarness({ probe: ({ pid }) => pid === 100 ? oldRead : Promise.resolve(replacementReady) });
  let done = false;
  const pending = h.supervisor.ensureReady({}, {}).then(() => { done = true; });
  h.children[0]!.events.emit("exit"); await h.tick();
  assert.equal(h.children.length, 2);
  finishOldRead(true); await Promise.resolve(); await Promise.resolve();
  await h.tick(); assert.equal(done, false); assert.equal(h.supervisor.isReady(), false);
  replacementReady = true; await h.tick(); await pending;
  assert.equal(h.supervisor.isReady(), true);
});

test("pre-aborted and unconfigured readiness requests do not launch a child", async () => {
  const h = harness();
  const controller = new AbortController();
  const reason = new Error("request left before discovery");
  controller.abort(reason);
  await assert.rejects(h.supervisor.ensureReady({}, { signal: controller.signal }), error => error === reason);
  await assert.rejects(h.supervisor.ensureReady({}), { message: "readiness port is not configured" });
  assert.equal(h.supervisor.getState(), "stopped");
  assert.equal(h.children.length, 0);
  assert.equal(h.tasks.size, 0);
});

test("readiness retries a failed discovery read and reuses the ready child", async () => {
  const reads: number[] = [];
  const h = readyHarness({ probe: async ({ pid }) => {
    reads.push(pid);
    if (reads.length === 1) throw new Error("discovery file not fully published");
    return true;
  } });
  try {
    const work = h.supervisor.ensureReady({});
    assert.deepEqual(reads, [100]);
    // The rejected read settles through the async readiness wrapper over several microtask
    // turns; let it schedule its retry at t=0 before the fake clock moves.
    await new Promise<void>(resolve => { setImmediate(resolve); });
    await h.tick(249);
    assert.equal(h.supervisor.isReady(), false);
    assert.deepEqual(reads, [100]);
    await h.tick(1);
    await work;
    assert.equal(h.supervisor.isReady(), true);
    await h.supervisor.ensureReady({});
    assert.deepEqual(reads, [100, 100]);
    assert.equal(h.children.length, 1);
    assert.equal(h.tasks.size, 0);
  } finally { h.supervisor.shutdown(); }
});

test("readiness after shutdown refuses demand without probing or scheduling work", async () => {
  const reads: number[] = [];
  const h = readyHarness({ probe: async ({ pid }) => { reads.push(pid); return true; } });
  h.supervisor.shutdown();
  await assert.rejects(h.supervisor.ensureReady({}), { name: 'Error', message: 'shutting down' });
  assert.deepEqual(reads, []);
  assert.equal(h.children.length, 0);
  assert.equal(h.tasks.size, 0);
  assert.equal(h.supervisor.getState(), 'shutting-down');
});

test("readiness demand respects cooldown after a failed on-demand launch", async () => {
  let launches = 0;
  let probes = 0;
  const failures: string[] = [];
  const tasks = new Set<() => void>();
  const supervisor = createDaemonSupervisor({
    now: () => 0,
    policy: createRespawnPolicy({ now: () => 0 }),
    scheduler: { schedule: ({ run }) => { tasks.add(run); return () => { tasks.delete(run); }; } },
    spawnDaemonProcess: () => { launches++; throw new Error('EACCES'); },
    terminateProcess: () => undefined,
    classifyExit: () => ({ isPortConflict: false, reason: 'crash' }),
    failureReporter: { clear() {}, record: ({ reason }) => { failures.push(reason); } },
    logger: { emit() {} },
    readiness: { isReady: async () => { probes++; return false; } },
  });
  assert.deepEqual(supervisor.ensureStarted(), { ok: true });
  await assert.rejects(supervisor.ensureReady({}), { name: 'Error', message: 'cooling down before trying again' });
  assert.equal(launches, 1);
  assert.equal(probes, 0);
  assert.equal(tasks.size, 0);
  assert.deepEqual(failures, ['failed to start daemon']);
  assert.equal(supervisor.getState(), 'stopped');
  supervisor.shutdown();
});

test("a spawn fault records one reference without exposing the command or arming backoff", () => {
  const errorId = "ERR-0001-0002-0003-0004";
  const { reporter, reports } = createRecordingReporter({ ids: [errorId], iso: "2026-01-01T00:00:00.000Z" });
  const h = harness({ launchFailures: [new Error("cannot launch /private/customer/daemon")], reporter });
  h.supervisor.start();
  assert.deepEqual(h.events, [{ type: "failure", at: 0, reason: "failed to start daemon", errorId }]);
  assert.deepEqual(reports.map(report => report.context.incidentId), [errorId]);
  assert.equal(h.tasks.size, 0);
  assert.equal(h.supervisor.restart().ok, true);
  assert.equal(h.children.length, 1);
});

test("counts an automatic restart only when its scheduled attempt runs", () => {
  const symptoms: string[] = [];
  const h = harness({ monitoring: { increment: ({ symptom }) => { symptoms.push(symptom); } } });
  h.supervisor.start();
  h.children[0]!.emitter.emit("exit", 1, null);
  assert.deepEqual(symptoms, []);
  h.retry();
  assert.deepEqual(symptoms, ["daemon.restart.unexpected"]);
  h.children[1]!.emitter.emit("exit", 1, null);
  h.supervisor.shutdown();
  h.retry();
  assert.equal(h.children.length, 2);
  assert.deepEqual(symptoms, ["daemon.restart.unexpected"]);
});

test("counts one unready startup without requiring a caller to wait", async () => {
  const symptoms: string[] = [];
  const h = readyHarness({ monitoring: { increment: ({ symptom }) => { symptoms.push(symptom); } } });
  try {
    h.supervisor.start();
    await h.tick(30_000);
    assert.deepEqual(symptoms, ["daemon.stalled"]);
    await h.tick(30_000);
    assert.deepEqual(symptoms, ["daemon.stalled"]);
    h.ready(100);
    await h.tick();
    await h.supervisor.ensureReady({});
    assert.equal(h.supervisor.isReady(), true);
  } finally { h.supervisor.shutdown(); }
});

test("cancels startup monitoring after readiness", async () => {
  const symptoms: string[] = [];
  const h = readyHarness({ monitoring: { increment: ({ symptom }) => { symptoms.push(symptom); } } });
  try {
    h.ready(100);
    await h.supervisor.ensureReady({});
    await h.tick(30_000);
    assert.deepEqual(symptoms, []);
  } finally { h.supervisor.shutdown(); }
});


test("counts a running stall once per outage and cancels probes when parking", async () => {
  const symptoms: string[] = [];
  const calls: { pid: number; signal: AbortSignal; answer: (healthy: boolean) => void }[] = [];
  const h = readyHarness({
    monitoring: { increment: ({ symptom }) => { symptoms.push(symptom); } },
    liveness: { intervalMs: 100, timeoutMs: 20, check: ({ pid, signal }) => new Promise(answer => {
      calls.push({ pid, signal, answer });
    }) },
  });
  try {
    h.ready(100);
    await h.supervisor.ensureReady({});
    await h.tick(100);
    assert.deepEqual(calls.map(call => call.pid), [100]);
    await h.tick(20);
    assert.equal(calls[0]!.signal.aborted, true);
    assert.deepEqual(symptoms, ["daemon.stalled"]);
    calls[0]!.answer(true);
    await h.tick(100);
    calls[1]!.answer(false);
    await h.tick(0);
    assert.deepEqual(symptoms, ["daemon.stalled"], "a late healthy response cannot reset the incident");
    await h.tick(100);
    calls[2]!.answer(true);
    await h.tick(0);
    await h.tick(100);
    calls[3]!.answer(false);
    await h.tick(0);
    assert.deepEqual(symptoms, ["daemon.stalled", "daemon.stalled"]);
    await h.tick(100);
    h.supervisor.markParking({ pid: 100 });
    assert.equal(calls[4]!.signal.aborted, true);
    await h.tick(1_000);
    assert.equal(calls.length, 5);
    assert.deepEqual(symptoms, ["daemon.stalled", "daemon.stalled"]);
  } finally { h.supervisor.shutdown(); }
});
