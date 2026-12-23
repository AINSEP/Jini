import assert from "node:assert/strict";
import { afterEach, test, vi } from "vitest";
import { collectSettledAgents, createCliProbeCache, createCliProbeQueue, type CliProbeProgress } from "../cli-probe-cache.js";
import { MODEL_CATALOG_TTL_MS, MODEL_NEGATIVE_TTL_MS } from "../model-discovery.js";

afterEach(() => { vi.restoreAllMocks(); });

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

test("cold and repeated requests return immediately while one background probe runs", async () => {
  const next = deferred<string[]>();
  const started = deferred<void>();
  let calls = 0;
  const cache = createCliProbeCache({ probeQueue: createCliProbeQueue(), initial: () => ["previous"], probe: () => {
    calls++; started.resolve(); return next.promise;
  } });
  assert.deepEqual(await cache.read({}), ["previous"]);
  await started.promise;
  assert.deepEqual(await cache.read({}), ["previous"]);
  assert.equal(calls, 1);
  next.resolve(["exact-model-v2"]);
  await cache.settled({});
  assert.deepEqual(await cache.read({}), ["exact-model-v2"]);
  assert.equal(calls, 1);
});

test("Rescan queues one forced refresh behind an in-flight probe and keeps the previous value", async () => {
  const first = deferred<string[]>();
  const started = deferred<void>();
  const forces: boolean[] = [];
  let active = 0;
  let peak = 0;
  const cache = createCliProbeCache({ probeQueue: createCliProbeQueue(), initial: () => ["previous"], probe: async ({ force }) => {
    forces.push(force); peak = Math.max(peak, ++active); started.resolve();
    const result = forces.length === 1 ? await first.promise : ["rescanned"];
    active--; return result;
  } });
  await cache.read({});
  await started.promise;
  assert.deepEqual(await cache.read({ force: true }), ["previous"]);
  assert.deepEqual(await cache.read({ force: true }), ["previous"]);
  first.resolve(["first"]);
  await cache.settled({});
  assert.deepEqual(await cache.read({}), ["rescanned"]);
  assert.deepEqual(forces, [false, true]);
  assert.equal(peak, 1);
});

test("failed background probes retain the cache and require an explicit Rescan to retry", async () => {
  let calls = 0;
  const cache = createCliProbeCache({ probeQueue: createCliProbeQueue(), initial: () => ["previous"], probe: async () => {
    if (++calls === 1) throw new Error("private stderr");
    return ["recovered"];
  } });
  await cache.read({}); await cache.settled({});
  assert.deepEqual(await cache.read({}), ["previous"]);
  assert.equal(calls, 1);
  await cache.read({ force: true }); await cache.settled({});
  assert.deepEqual(await cache.read({}), ["recovered"]);
});

for (const initialFailure of [true, false]) {
  test(`${initialFailure ? "initial" : "post-expiry"} rejection retains the snapshot and retries after the supplied cooldown`, async () => {
    let now = 0;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    let calls = 0;
    const cache = createCliProbeCache({ probeQueue: createCliProbeQueue(),
      initial: () => ["initial"],
      probe: async () => {
        calls++;
        if (calls === (initialFailure ? 1 : 2)) throw new Error("private stderr");
        return [calls === 1 ? "previous" : "recovered"];
      },
    }, { expiresAt: () => now + MODEL_CATALOG_TTL_MS, retryAfterMs: MODEL_NEGATIVE_TTL_MS });
    await cache.read({});
    await cache.settled({});
    if (!initialFailure) {
      now = MODEL_CATALOG_TTL_MS;
      await cache.read({});
      await cache.settled({});
    }
    const failedAt = now;
    const failedCalls = calls;
    const retained = initialFailure ? ["initial"] : ["previous"];
    for (const elapsed of [0, MODEL_NEGATIVE_TTL_MS - 1]) {
      now = failedAt + elapsed;
      assert.deepEqual(await cache.read({}), retained);
      await cache.settled({});
      assert.equal(calls, failedCalls);
    }
    now = failedAt + MODEL_NEGATIVE_TTL_MS;
    assert.deepEqual(await cache.read({}), retained);
    await cache.settled({});
    assert.equal(calls, failedCalls + 1);
    assert.deepEqual(await cache.read({}), ["recovered"]);
  });
}

for (const [freshness, ttl] of [["offline-fallback", MODEL_NEGATIVE_TTL_MS], ["fresh", MODEL_CATALOG_TTL_MS]] as const) {
  test(`${freshness} inventory refreshes lazily at its catalog expiry`, async () => {
    let now = 0;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    let calls = 0;
    const previous = { freshness, expiresAt: new Date(ttl).toISOString(), models: ["previous"] };
    const cache = createCliProbeCache({ probeQueue: createCliProbeQueue(),
      initial: () => previous,
      probe: async () => ++calls === 1 ? previous : {
        freshness: "fresh" as const, expiresAt: new Date(now + MODEL_CATALOG_TTL_MS).toISOString(), models: ["recovered"],
      },
    }, { expiresAt: ({ snapshot }) => Date.parse(snapshot.expiresAt) });
    assert.deepEqual(await cache.read({}), previous);
    await cache.settled({});
    now = ttl - 1;
    assert.deepEqual(await cache.read({}), previous);
    await cache.settled({});
    assert.equal(calls, 1);
    now++;
    // Reads retain the settled snapshot while one background discovery updates it.
    assert.deepEqual(await cache.read({}), previous);
    await cache.read({});
    await cache.settled({});
    assert.equal(calls, 2);
    assert.deepEqual((await cache.read({})).models, ["recovered"]);
    assert.equal((await cache.read({})).freshness, "fresh");
    assert.equal(cache.isPending({}), false);
  });
}

test("caches sharing one probe queue never run their probes concurrently", async () => {
  const probeQueue = createCliProbeQueue();
  let running = 0, overlap = false;
  const gate = deferred<void>();
  const probe = async () => { running += 1; overlap ||= running > 1; await gate.promise; running -= 1; return ["next"]; };
  const first = createCliProbeCache({ probeQueue, initial: () => ["a"], probe });
  const second = createCliProbeCache({ probeQueue, initial: () => ["b"], probe });
  await first.read({}); await second.read({});
  await new Promise((resolve) => { setImmediate(resolve); });
  await new Promise((resolve) => { setImmediate(resolve); });
  gate.resolve();
  await first.settled({}); await second.settled({});
  assert.equal(overlap, false);
  assert.deepEqual([await first.read({}), await second.read({})], [["next"], ["next"]]);
});

type Row = { id: string; v: string };

/** A completion-order stream whose items are released one at a time by the test. */
function controlledStream(): { stream: AsyncIterable<Row>; push: (row: Row) => void; end: () => void } {
  const queue: (Row | null)[] = [];
  let wake: (() => void) | undefined;
  const notify = () => { wake?.(); wake = undefined; };
  return {
    push: (row) => { queue.push(row); notify(); },
    end: () => { queue.push(null); notify(); },
    stream: { async *[Symbol.asyncIterator]() {
      for (;;) {
        if (queue.length === 0) await new Promise<void>(resolve => { wake = resolve; });
        const next = queue.shift()!;
        if (next === null) return;
        yield next;
      }
    } },
  };
}

// Regression: the chat waited for the slowest CLI (aider 11.4 s) although Claude Code answered in
// 0.2 s, because the inventory only knew "a scan is running", never which agent it was waiting for.
test("a fast agent reads settled and served while a slow one is still probing", async () => {
  const source = controlledStream();
  const initial: Row[] = [{ id: "claude", v: "placeholder" }, { id: "aider", v: "placeholder" }];
  const cache = createCliProbeCache<Row[]>({ probeQueue: createCliProbeQueue(), initial: () => initial,
    probe: (_input, progress) => collectSettledAgents({ stream: source.stream, current: initial, progress }) });
  await cache.read({});
  assert.deepEqual([cache.isPending({ key: "claude" }), cache.isPending({ key: "aider" })], [true, true]);
  await new Promise((resolve) => { setImmediate(resolve); });
  source.push({ id: "claude", v: "live" });
  await vi.waitFor(() => { assert.equal(cache.isPending({ key: "claude" }), false); });
  assert.equal(cache.isPending({ key: "aider" }), true);
  assert.equal(cache.isPending({}), true);
  assert.deepEqual(await cache.read({}), [{ id: "claude", v: "live" }, { id: "aider", v: "placeholder" }]);
  source.push({ id: "aider", v: "live" });
  source.end();
  await cache.settled({});
  assert.deepEqual([cache.isPending({ key: "claude" }), cache.isPending({ key: "aider" }), cache.isPending({})], [false, false, false]);
  assert.deepEqual(await cache.read({}), [{ id: "claude", v: "live" }, { id: "aider", v: "live" }]);
});

test("a new scan makes every key pending again until its probe publishes", async () => {
  let scans = 0;
  const gate = deferred<void>();
  const cache = createCliProbeCache<string[]>({ probeQueue: createCliProbeQueue(), initial: () => [],
    probe: async (_input, progress) => {
      scans++;
      if (scans === 1) { progress.publish({ snapshot: ["claude"], pendingKeys: [] }); return ["claude"]; }
      await gate.promise;
      return ["claude"];
    } });
  await cache.read({}); await cache.settled({});
  assert.equal(cache.isPending({ key: "claude" }), false);
  await cache.read({ force: true });
  assert.equal(cache.isPending({ key: "claude" }), true);
  gate.resolve();
  await cache.settled({});
  assert.equal(cache.isPending({ key: "claude" }), false);
});

test("a publish after its scan ended changes neither the snapshot nor the pending keys", async () => {
  let late: CliProbeProgress<string[]> | undefined;
  const cache = createCliProbeCache<string[]>({ probeQueue: createCliProbeQueue(), initial: () => ["initial"],
    probe: async (_input, progress) => { late = progress; return ["settled"]; } });
  await cache.read({}); await cache.settled({});
  late!.publish({ snapshot: ["stale"], pendingKeys: ["claude"] });
  assert.deepEqual(await cache.read({}), ["settled"]);
  assert.equal(cache.isPending({ key: "claude" }), false);
});

test("collectSettledAgents keeps the current order, appends new ids, and drops rows the stream never answered", async () => {
  const published: { snapshot: Row[]; pendingKeys: readonly string[] }[] = [];
  const progress: CliProbeProgress<Row[]> = { publish: (update) => { published.push(update); } };
  async function* stream() { yield { id: "b", v: "live" }; yield { id: "new", v: "live" }; }
  const current = [{ id: "a", v: "old" }, { id: "b", v: "old" }];
  const result = await collectSettledAgents({ stream: stream(), current, progress }, { expectedIds: ["a", "b", "new"] });
  assert.deepEqual(published.map(update => update.pendingKeys), [["a", "new"], ["a"]]);
  assert.deepEqual(published[0]!.snapshot, [{ id: "a", v: "old" }, { id: "b", v: "live" }]);
  assert.deepEqual(result, [{ id: "b", v: "live" }, { id: "new", v: "live" }]);
});

test("await mode returns one completed snapshot for overlapping cold and forced reads", async () => {
  const next = deferred<string[]>();
  const forces: boolean[] = [];
  const cache = createCliProbeCache({
    initial: () => { throw new Error("await mode should not use the initial snapshot"); },
    probeQueue: createCliProbeQueue(),
    probe: ({ force }) => { forces.push(force); return next.promise; },
  }, { mode: "await" });
  const cold = cache.read({});
  assert.equal(cache.read({ force: true }), cold);
  assert.equal(cache.read({ force: true }), cold);
  next.resolve(["completed"]);
  assert.deepEqual(await cold, ["completed"]);
  await cache.settled({});
  assert.deepEqual(forces, [false]);
  assert.deepEqual(await cache.read({}), ["completed"]);
  assert.deepEqual(forces, [false]);
});

test("await mode shares failure, leaves a fresh snapshot usable, and retries on the next forced read", async () => {
  const failure = new Error("probe failed");
  let calls = 0;
  const probeQueue = createCliProbeQueue();
  const cache = createCliProbeCache({
    initial: () => "initial",
    probeQueue,
    probe: async () => {
      calls++;
      if (calls === 2) throw failure;
      return "result " + calls;
    },
  }, { mode: "await" });
  assert.equal(await cache.read({}), "result 1");
  const forced = cache.read({ force: true });
  assert.equal(cache.read({ force: true }), forced);
  assert.equal(await cache.read({}), "result 1");
  await assert.rejects(forced, error => error === failure);
  assert.equal(await cache.read({ force: true }), "result 3");
});

test("an initial await mode failure is retryable without forcing", async () => {
  let attempts = 0;
  const cache = createCliProbeCache({
    initial: () => "initial",
    probeQueue: createCliProbeQueue(),
    probe: async () => {
      if (++attempts === 1) throw new Error("unavailable");
      return "ready";
    },
  }, { mode: "await" });
  await assert.rejects(cache.read({}), /unavailable/);
  assert.equal(await cache.read({}), "ready");
});

test("await mode waits for a complete snapshot when the successful TTL expires", async () => {
  let now = 1;
  vi.spyOn(Date, "now").mockImplementation(() => now);
  const complete = deferred<string>();
  const started = deferred<void>();
  let calls = 0;
  const cache = createCliProbeCache({
    initial: () => "initial",
    probeQueue: createCliProbeQueue(),
    probe: async (_input, progress) => {
      if (++calls === 1) return "original";
      progress.publish({ snapshot: "partial", pendingKeys: ["remaining"] });
      started.resolve();
      return complete.promise;
    },
  }, { mode: "await", expiresAt: () => now + 10 });
  assert.equal(await cache.read({}), "original");
  now = 11;
  const read = cache.read({});
  await started.promise;
  assert.equal(cache.read({}), read);
  assert.equal(cache.isPending({ key: "remaining" }), true);
  assert.equal(cache.isPending({ key: "settled" }), false);
  complete.resolve("complete");
  assert.equal(await read, "complete");
  assert.equal(await cache.read({}), "complete");
});

test("fresh callers during a running scan share one follow-up scan and get its result", async () => {
  const first = deferred<string[]>();
  const started = deferred<void>();
  let calls = 0;
  const cache = createCliProbeCache({ probeQueue: createCliProbeQueue(), initial: () => ["previous"], probe: async () => {
    started.resolve();
    return ++calls === 1 ? first.promise : ["after-the-call"];
  } });
  await cache.read({});
  await started.promise;
  const waiting = [cache.fresh({}), cache.fresh({})];
  first.resolve(["before-the-call"]);
  assert.deepEqual(await Promise.all(waiting), [["after-the-call"], ["after-the-call"]]);
  assert.equal(calls, 2);
});

test("fresh rejects with its scan's error in both modes", async () => {
  for (const mode of ["background", "await"] as const) {
    const cache = createCliProbeCache({ probeQueue: createCliProbeQueue(), initial: () => ["previous"],
      probe: async () => { throw new Error("made-up probe failure"); } }, { mode });
    await assert.rejects(cache.fresh({}), /made-up probe failure/);
    await cache.settled({});
  }
});
