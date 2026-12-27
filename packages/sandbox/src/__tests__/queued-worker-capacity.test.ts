import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { setImmediate as nextTurn } from "node:timers/promises";
import { test } from "vitest";
import {
  createQueuedWorkerCapacity,
  runInWorkerSandbox,
  WorkerCapacityCancelledError,
  WorkerCapacityError,
  type QueuedWorkerCapacity,
  type WorkerSandboxOptions,
  type WorkerSubscription,
} from "../node-worker.js";
import { createPerCallWorkerRunner } from "../node-worker/per-call-runner.js";

function harness(limits = { maxConcurrent: 2, maxQueued: 3 }) {
  const workers: { payload: unknown; reply: (message: unknown) => void; crash: () => void }[] = [];
  const timers: (() => void)[] = [];
  const capacity = createQueuedWorkerCapacity(limits);
  const ports = {
    workerFactory: {
      spawn({ payload }: { payload: unknown }) {
        const listeners: Partial<Record<WorkerSubscription["event"], WorkerSubscription["listener"]>> = {};
        workers.push({
          payload,
          reply: (message) => (listeners.message as (input: { message: unknown }) => void)({ message }),
          crash: () => (listeners.error as (input: { error: Error }) => void)({ error: new Error("worker crashed") }),
        });
        return {
          once: (input: WorkerSubscription) => { listeners[input.event] = input.listener; },
          terminate: async () => 0,
        };
      },
    },
    scheduler: { schedule: ({ run }: { run: () => void }) => { timers.push(run); return () => {}; } },
  };
  const run = (input: string, options: WorkerSandboxOptions = {}, shared: QueuedWorkerCapacity = capacity) =>
    runInWorkerSandbox({
      ...ports, capacity: shared, workerEntry: "/host/worker.js", input, errorLabel: "Job",
      defaultTimeoutMs: 5000, defaultResourceLimits: {}, decodeResult: ({ message }) => message,
    }, options);
  return { capacity, ports, workers, timers, run };
}

test("five calls over two slots all succeed, admitted in first-in order", async () => {
  const h = harness();
  const results = Promise.all(["a", "b", "c", "d", "e"].map((input) => h.run(input)));
  await nextTurn();
  assert.equal(h.workers.length, 2);
  assert.equal(h.timers.length, 2, "a waiting call has no running timeout");
  for (let index = 0; index < 5; index++) {
    h.workers[index]!.reply(h.workers[index]!.payload);
    await nextTurn();
  }
  assert.deepEqual(await results, ["a", "b", "c", "d", "e"]);
  assert.deepEqual(h.workers.map((worker) => worker.payload), ["a", "b", "c", "d", "e"]);
  assert.equal(h.timers.length, 5);
});

test("a full queue refuses with its size and leaves the waiting calls in place", async () => {
  const h = harness({ maxConcurrent: 1, maxQueued: 1 });
  const first = h.run("a");
  const second = h.run("b");
  await assert.rejects(h.run("c"), (error) =>
    error instanceof WorkerCapacityError && error.message === "Worker capacity queue is full (1 waiting); retry shortly");
  await nextTurn();
  h.workers[0]!.reply("a");
  await nextTurn();
  h.workers[1]!.reply("b");
  assert.deepEqual(await Promise.all([first, second]), ["a", "b"]);
});

test("aborting while waiting rejects, spawns nothing and frees the queue entry", async () => {
  const h = harness({ maxConcurrent: 1, maxQueued: 1 });
  const first = h.run("a");
  const controller = new AbortController();
  const second = h.run("b", { signal: controller.signal });
  controller.abort("no longer needed");
  await assert.rejects(second, (error) =>
    error instanceof WorkerCapacityCancelledError && error.cause === "no longer needed"
    && error.message === "Worker request was cancelled while waiting for worker capacity");
  const third = h.run("c"); // Fits only if the aborted entry left the queue.
  await nextTurn();
  h.workers[0]!.reply("a");
  await nextTurn();
  h.workers[1]!.reply("c");
  assert.deepEqual(await Promise.all([first, third]), ["a", "c"]);
  assert.deepEqual(h.workers.map((worker) => worker.payload), ["a", "c"]);
});

test("an already aborted signal never takes a free slot", async () => {
  const h = harness({ maxConcurrent: 1, maxQueued: 1 });
  await assert.rejects(h.run("a", { signal: AbortSignal.abort() }), WorkerCapacityCancelledError);
  assert.equal(h.workers.length, 0);
  h.capacity.acquire({})();
});

test("an abort just after a free slot is granted returns the slot without spawning", async () => {
  const h = harness({ maxConcurrent: 1, maxQueued: 1 });
  const controller = new AbortController();
  const result = h.run("a", { signal: controller.signal });
  controller.abort();
  await assert.rejects(result, WorkerCapacityCancelledError);
  assert.equal(h.workers.length, 0);
  h.capacity.acquire({})();
});

test("an admitted waiter drops its abort listener, and a late abort changes nothing", async () => {
  const h = harness({ maxConcurrent: 1, maxQueued: 1 });
  const first = h.run("a");
  const controller = new AbortController();
  const second = h.run("b", { signal: controller.signal });
  await nextTurn();
  assert.equal(getEventListeners(controller.signal, "abort").length, 1);
  h.workers[0]!.reply("a");
  await nextTurn();
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);
  controller.abort();
  h.workers[1]!.reply("b");
  assert.deepEqual(await Promise.all([first, second]), ["a", "b"]);
});

test("crashes, timeouts, spawn failures and codec failures each pass the slot on", async () => {
  const h = harness({ maxConcurrent: 1, maxQueued: 4 });
  const crashed = assert.rejects(h.run("a"), /worker crashed/);
  const timedOut = assert.rejects(h.run("b"), /Job exceeded 5000ms timeout/);
  const unspawned = assert.rejects(runInWorkerSandbox({
    ...h.ports, capacity: h.capacity, workerEntry: "/host/worker.js", input: "c", errorLabel: "Job",
    defaultTimeoutMs: 5000, defaultResourceLimits: {}, decodeResult: () => "unused",
    workerFactory: { spawn: () => { throw new Error("spawn failed"); } },
  }), /spawn failed/);
  const undecoded = assert.rejects(runInWorkerSandbox({
    ...h.ports, capacity: h.capacity, workerEntry: "/host/worker.js", input: "d", errorLabel: "Job",
    defaultTimeoutMs: 5000, defaultResourceLimits: {}, decodeResult: () => { throw new Error("bad reply"); },
  }), /bad reply/);
  const last = h.run("e");
  await nextTurn();
  h.workers[0]!.crash();
  await nextTurn();
  h.timers[1]!();
  await nextTurn();
  h.workers[2]!.reply("d");
  await nextTurn();
  h.workers[3]!.reply("e");
  await Promise.all([crashed, timedOut, unspawned, undecoded]);
  assert.equal(await last, "e");
});

test("acquire never waits, and a lease released twice admits only one waiter", async () => {
  const capacity = createQueuedWorkerCapacity({ maxConcurrent: 1, maxQueued: 2 });
  const release = capacity.acquire({});
  assert.throws(() => capacity.acquire({}), WorkerCapacityError);
  let admitted = 0;
  const waiters = [capacity.acquireWhenFree({}), capacity.acquireWhenFree({})];
  for (const waiter of waiters) void waiter.then(() => { admitted++; });
  release(); release();
  await nextTurn();
  assert.equal(admitted, 1);
  (await waiters[0]!)();
  (await waiters[1]!)();
  capacity.acquire({})();
});

test("queued capacity rejects invalid bounds", () => {
  for (const bad of [0, -1, 1.5, NaN, Infinity]) {
    assert.throws(() => createQueuedWorkerCapacity({ maxConcurrent: bad, maxQueued: 1 }), RangeError);
    assert.throws(() => createQueuedWorkerCapacity({ maxConcurrent: 1, maxQueued: bad }), RangeError);
  }
});

test("the per-call runner queues on a shared capacity and cancels by per-call signal", async () => {
  const h = harness({ maxConcurrent: 1, maxQueued: 2 });
  const runner = createPerCallWorkerRunner<string, unknown>({
    env: {}, entryDirectory: "/host", workerEntryName: "worker", moduleExtension: ".js",
    typescriptBootstrapPath: "/host/bootstrap.cjs", timeoutEnvKey: "JOB_TIMEOUT_MS",
    defaultTimeoutMs: 5000, maxTimeoutMs: 10000, defaultResourceLimits: {},
    errorLabel: () => "Job", decodeResult: ({ message }) => message,
  }, { ...h.ports, capacity: h.capacity });
  const controller = new AbortController();
  const first = runner("a");
  const cancelled = assert.rejects(runner("b", { signal: controller.signal }), WorkerCapacityCancelledError);
  const third = runner("c");
  controller.abort();
  await cancelled;
  await nextTurn();
  h.workers[0]!.reply("a");
  await nextTurn();
  h.workers[1]!.reply("c");
  assert.deepEqual(await Promise.all([first, third]), ["a", "c"]);
});
