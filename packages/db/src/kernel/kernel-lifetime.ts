import { AsyncLocalStorage } from "node:async_hooks";

/** Drain admitted work even if it has not reached the driver's connection pool yet. */
export function createKernelLifetime({ close: closeDriver }: { close: () => Promise<void> }) {
  const pending = new Set<Promise<unknown>>();
  const admission = new AsyncLocalStorage<{ active: boolean }>();
  let closing: Promise<void> | undefined;

  function admit<T>(work: () => Promise<T>): Promise<T> {
    // A submitted transaction still needs its nested calls to finish after shutdown begins.
    if (closing && !admission.getStore()?.active) return Promise.reject(new Error("The database is closing."));
    const turn = { active: true };
    const operation = admission.run(turn, () => Promise.resolve().then(work));
    pending.add(operation);
    const settle = () => {
      turn.active = false;
      pending.delete(operation);
    };
    void operation.then(settle, settle);
    return operation;
  }

  async function drain(): Promise<void> {
    // Nested work may be admitted while earlier operations are draining.
    while (pending.size > 0) await Promise.allSettled(pending);
    await closeDriver();
  }

  function close(): Promise<void> {
    if (admission.getStore()?.active) return Promise.reject(new Error("The database cannot close inside an active operation."));
    return closing ??= Promise.resolve().then(drain);
  }

  return { admit, close };
}
