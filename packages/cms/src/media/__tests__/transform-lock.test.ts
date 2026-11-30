/** Characterizes the media lock before considering a merge with sidecar's keyed serializer. */
import { test } from "vitest";
import assert from "node:assert/strict";
import { createKeyedLock, withRenditionLock, withTransformRegistryLock } from "../transform-lock.js";
import { withSha256Lock } from "../blob-gc-lock.js";

function deferred(_required: Record<string, never>) {
  let resolve!: () => void;
  const promise = new Promise<void>(release => { resolve = release; });
  return { promise, resolve };
}

test("a cold media lock starts work before an already queued microtask checkpoint", async () => {
  const lock = createKeyedLock({});
  const order: string[] = [];
  const call = lock({ key: "asset", criticalSection: async () => { order.push("work"); } });
  assert.deepEqual<string[]>(order, []);
  // The resolved priorTail schedules work directly; sidecar inserts afterSettled first.
  queueMicrotask(() => { order.push("checkpoint"); });
  await call;
  assert.deepEqual(order, ["work", "checkpoint"]);
});

test("same-key media jobs run FIFO and return their own values", async () => {
  const lock = createKeyedLock({});
  const gate = deferred({});
  const started = deferred({});
  const order: string[] = [];
  const value = { rendition: "first" };
  const first = lock({ key: "asset", criticalSection: async () => {
    order.push("first-start");
    started.resolve();
    await gate.promise;
    order.push("first-end");
    return value;
  } });
  const second = lock({ key: "asset", criticalSection: async () => { order.push("second"); return "second"; } });
  await started.promise;
  assert.deepEqual(order, ["first-start"]);
  gate.resolve();
  assert.equal(await first, value);
  assert.equal(await second, "second");
  assert.deepEqual(order, ["first-start", "first-end", "second"]);
});

test("different media keys progress independently", async () => {
  const lock = createKeyedLock({});
  const gate = deferred({});
  const started = deferred({});
  const order: string[] = [];
  const first = lock({ key: "a", criticalSection: async () => {
    order.push("a-start");
    started.resolve();
    await gate.promise;
    order.push("a-end");
  } });
  await started.promise;
  try {
    assert.equal(await lock({ key: "b", criticalSection: async () => { order.push("b"); return 42; } }), 42);
    assert.deepEqual(order, ["a-start", "b"]);
  } finally {
    gate.resolve();
    await first;
  }
  assert.deepEqual(order, ["a-start", "b", "a-end"]);
});

test.each(["throw", "reject"])("a media job's %s preserves error identity without poisoning queued work", async mode => {
  const lock = createKeyedLock({});
  const failure = new Error("rendition generation failed");
  const order: string[] = [];
  const first = lock({ key: "asset", criticalSection: () => {
    order.push("first");
    if (mode === "throw") throw failure;
    return Promise.reject(failure);
  } });
  const rejected = assert.rejects(first, error => error === failure);
  const second = lock({ key: "asset", criticalSection: async () => { order.push("second"); return "recovered"; } });
  await rejected;
  assert.equal(await second, "recovered");
  assert.deepEqual(order, ["first", "second"]);
});

test.each(["fulfil", "reject"])("an older job's %s cleanup cannot release a newer media tail", async mode => {
  const lock = createKeyedLock({});
  const firstGate = deferred({});
  const secondGate = deferred({});
  const secondStarted = deferred({});
  const failure = new Error("first rendition failed");
  const order: string[] = [];
  const first = lock({ key: "asset", criticalSection: async () => {
    await firstGate.promise;
    if (mode === "reject") throw failure;
  } });
  const firstSettled = mode === "reject" ? assert.rejects(first, error => error === failure) : first;
  const second = lock({ key: "asset", criticalSection: async () => {
    order.push("second-start");
    secondStarted.resolve();
    await secondGate.promise;
    order.push("second-end");
  } });
  firstGate.resolve();
  await firstSettled;
  await secondStarted.promise;
  const third = lock({ key: "asset", criticalSection: async () => { order.push("third"); } });
  // Drain a turn so a third job that escaped the newer tail has time to expose the race.
  await new Promise<void>(resolve => { setImmediate(resolve); });
  assert.deepEqual(order, ["second-start"]);
  secondGate.resolve();
  await Promise.all([second, third]);
  assert.deepEqual(order, ["second-start", "second-end", "third"]);
});

test.each([0, 1, 2, 3, 4])("blocking media namespace %i does not hold any other namespace", async heldIndex => {
  const locks = [createKeyedLock({}), createKeyedLock({}), withTransformRegistryLock, withRenditionLock, withSha256Lock];
  const gate = deferred({});
  const calls = locks.map((lock, index) => lock({ key: "shared-key", criticalSection: async () => {
    if (index === heldIndex) await gate.promise;
    return index;
  } }));
  try {
    const independent = calls.filter((_call, index) => index !== heldIndex);
    assert.deepEqual(await Promise.all(independent), [0, 1, 2, 3, 4].filter(index => index !== heldIndex));
  } finally {
    gate.resolve();
    assert.equal(await calls[heldIndex], heldIndex);
  }
});

test("media rejection cleanup creates no unhandled derived promise and the key can be reused", async () => {
  const lock = createKeyedLock({});
  const failure = new Error("rendition generation rejected");
  const unhandled: unknown[] = [];
  const listener = (reason: unknown): void => { unhandled.push(reason); };
  process.on("unhandledRejection", listener);
  try {
    await assert.rejects(lock({ key: "asset", criticalSection: () => Promise.reject(failure) }), error => error === failure);
    await new Promise<void>(resolve => { setImmediate(resolve); });
    assert.deepEqual(unhandled, []);
    assert.equal(await lock({ key: "asset", criticalSection: async () => "reused" }), "reused");
  } finally {
    process.off("unhandledRejection", listener);
  }
});
