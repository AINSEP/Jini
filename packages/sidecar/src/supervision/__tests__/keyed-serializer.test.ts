/**
 * @file Direct tests for `keyed-serializer.ts`. No Electron, no real child process — pure promise
 * ordering, asserted against a controllable fake `fn`.
 */
import { test } from "vitest";
import assert from "node:assert/strict";

import { createKeyedSerializer } from "../supervisor.js";

function deferred() {
  let resolve!: (value?: unknown) => void;
  const promise = new Promise((r) => (resolve = r));
  return { promise, resolve };
}

test("run() resolves to fn's own return value", async () => {
  const { run } = createKeyedSerializer({});
  const result = await run({ key: "site-a", fn: () => Promise.resolve(42) });
  assert.equal(result, 42);
});

test("two calls for the SAME key run strictly one after another, never overlapping", async () => {
  const { run } = createKeyedSerializer({});
  const order: string[] = [];
  const first = deferred();

  const call1 = run({ key: "site-a", fn: async () => {
    order.push("1-start");
    await first.promise;
    order.push("1-end");
  } });
  const call2 = run({ key: "site-a", fn: async () => {
    order.push("2-start");
  } });

  // call2's body must not have run yet — call1 is still awaiting `first`.
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(order, ["1-start"]);

  first.resolve();
  await Promise.all([call1, call2]);
  assert.deepEqual(order, ["1-start", "1-end", "2-start"]);
});

test("calls for DIFFERENT keys are never serialized against each other", async () => {
  const { run } = createKeyedSerializer({});
  const order: string[] = [];
  const blockA = deferred();

  const callA = run({ key: "site-a", fn: async () => {
    order.push("a-start");
    await blockA.promise;
    order.push("a-end");
  } });
  const callB = run({ key: "site-b", fn: async () => {
    order.push("b-start");
    order.push("b-end");
  } });

  await callB;
  assert.deepEqual(order, ["a-start", "b-start", "b-end"]);

  blockA.resolve();
  await callA;
  assert.deepEqual(order, ["a-start", "b-start", "b-end", "a-end"]);
});

test("a failed call does not block the next call queued behind it for the same key", async () => {
  const { run } = createKeyedSerializer({});
  const order: string[] = [];

  const call1 = run({ key: "site-a", fn: async () => {
    order.push("1");
    throw new Error("boom");
  } });
  const call2 = run({ key: "site-a", fn: async () => {
    order.push("2");
    return "ok";
  } });

  await assert.rejects(call1, /boom/);
  assert.equal(await call2, "ok");
  assert.deepEqual(order, ["1", "2"]);
});


test("settling an older job cannot release a newer same-key tail", async () => {
  const { run } = createKeyedSerializer({});
  const first = deferred();
  const second = deferred();
  const started = deferred();
  const order: string[] = [];
  const one = run({ key: "a", fn: () => first.promise });
  const two = run({ key: "a", fn: async () => {
    order.push("two");
    started.resolve();
    await second.promise;
  } });
  first.resolve();
  await one;
  await started.promise;
  const three = run({ key: "a", fn: () => { order.push("three"); } });
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(order, ["two"]);
  second.resolve();
  await Promise.all([two, three]);
  assert.deepEqual(order, ["two", "three"]);
});

test("a cold serializer starts work after an already queued microtask checkpoint", async () => {
  const { run } = createKeyedSerializer({});
  const order: string[] = [];
  const call = run({ key: "site-a", fn: () => { order.push("work"); } });
  assert.deepEqual<string[]>(order, []);
  // afterSettled adds a reaction before fn; media's keyed lock starts before this checkpoint.
  queueMicrotask(() => { order.push("checkpoint"); });
  await call;
  assert.deepEqual(order, ["checkpoint", "work"]);
});

test("a synchronous throw preserves its identity and lets queued same-key work proceed", async () => {
  const { run } = createKeyedSerializer({});
  const failure = new Error("site launch failed");
  const order: string[] = [];
  const first = run({ key: "site-a", fn: () => { order.push("first"); throw failure; } });
  const rejected = assert.rejects(first, error => error === failure);
  const second = run({ key: "site-a", fn: () => { order.push("second"); return "recovered"; } });
  await rejected;
  assert.equal(await second, "recovered");
  assert.deepEqual(order, ["first", "second"]);
});

test("separate serializer instances never share a key namespace", async () => {
  const first = createKeyedSerializer({});
  const second = createKeyedSerializer({});
  const gate = deferred();
  const held = first.run({ key: "same-key", fn: () => gate.promise });
  try {
    const value = { site: "second-instance" };
    assert.equal(await second.run({ key: "same-key", fn: () => value }), value);
  } finally {
    gate.resolve();
    await held;
  }
});

test("rejection cleanup creates no unhandled derived promise", async () => {
  const { run } = createKeyedSerializer({});
  const failure = new Error("site launch rejected");
  const unhandled: unknown[] = [];
  const listener = (reason: unknown): void => { unhandled.push(reason); };
  process.on("unhandledRejection", listener);
  try {
    await assert.rejects(run({ key: "site-a", fn: () => Promise.reject(failure) }), error => error === failure);
    // Node reports unhandled rejections at the end of a turn, after promise reactions drain.
    await new Promise<void>(resolve => { setImmediate(resolve); });
    assert.deepEqual(unhandled, []);
    assert.equal(await run({ key: "site-a", fn: () => "reused" }), "reused");
  } finally {
    process.off("unhandledRejection", listener);
  }
});

test("rejecting an older job cannot release a newer same-key tail", async () => {
  const { run } = createKeyedSerializer({});
  const firstGate = deferred();
  const secondGate = deferred();
  const secondStarted = deferred();
  const failure = new Error("first site launch failed");
  const order: string[] = [];
  const first = run({ key: "a", fn: async () => { await firstGate.promise; throw failure; } });
  const rejected = assert.rejects(first, error => error === failure);
  const second = run({ key: "a", fn: async () => {
    order.push("second-start");
    secondStarted.resolve();
    await secondGate.promise;
    order.push("second-end");
  } });
  firstGate.resolve();
  await rejected;
  await secondStarted.promise;
  const third = run({ key: "a", fn: () => { order.push("third"); } });
  await new Promise<void>(resolve => { setImmediate(resolve); });
  assert.deepEqual(order, ["second-start"]);
  secondGate.resolve();
  await Promise.all([second, third]);
  assert.deepEqual(order, ["second-start", "second-end", "third"]);
});
