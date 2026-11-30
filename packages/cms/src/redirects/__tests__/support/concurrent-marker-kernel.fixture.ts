import { AsyncLocalStorage } from "node:async_hooks";
import type { MarkerStore } from "../../../trash/site/adapters/marker-sql.js";

function deferred(_required: Record<string, never>) {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

interface Transaction { releases: Map<string, () => void> }

/** Injected transaction scheduler over real SQL rows. Unlike SQLite's single writer, independent
 * READ COMMITTED transactions can both read a count before either writes. Only lockKey serializes
 * them here. This fixture models that scheduling, not rollback: losing writes must refuse BEFORE
 * mutation, and the tests assert their rows and Trash index entries remain untouched.
 */
export function concurrentMarkerKernel({ base }: { base: MarkerStore }) {
  const scope = new AsyncLocalStorage<Transaction>();
  const tails = new Map<string, Promise<void>>();
  const queued = deferred({});
  const counted = deferred({});
  const resume = deferred({});
  let pauseCount = false;
  const transaction: MarkerStore["transaction"] = async (work) => {
    if (scope.getStore()) return work();
    const tx: Transaction = { releases: new Map() };
    return scope.run(tx, async () => {
      try { return await work(); }
      finally { for (const release of tx.releases.values()) release(); }
    });
  };
  const lockKey: MarkerStore["lockKey"] = async (key) => {
    const tx = scope.getStore();
    if (!tx) throw new Error("The concurrency fixture needs a transaction before taking a lock.");
    if (tx.releases.has(key)) return;
    const prior = tails.get(key);
    const next = deferred({});
    tails.set(key, next.promise);
    if (prior) { queued.resolve(); await prior; }
    tx.releases.set(key, () => {
      if (tails.get(key) === next.promise) tails.delete(key);
      next.resolve();
    });
  };
  const run: MarkerStore["run"] = async (work) => {
    const result = await base.run(work);
    if (pauseCount && typeof result === "object" && result !== null && "count" in result) {
      pauseCount = false;
      counted.resolve();
      await resume.promise;
    }
    return result;
  };
  const kernel: MarkerStore = { ...base, transaction, lockKey, run, inTransaction: () => scope.getStore() !== undefined };
  return { kernel, queued: queued.promise, counted: counted.promise, resume: resume.resolve, arm: () => { pauseCount = true; } };
}
