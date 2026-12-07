import { AsyncLocalStorage } from 'node:async_hooks';
import type { StorageKernel } from '@jini-ai/core/contracts/storage';
import type { Kysely } from 'kysely';

export type FencedSqlKernel = StorageKernel<Kysely<unknown>>;
const sessionBrand: unique symbol = Symbol('fenced outbox transaction');
type Session = { kernel: FencedSqlKernel; run<T>(write: () => Promise<T>): Promise<T> };
export type SqlFencedOutboxTransaction = { readonly [sessionBrand]: Session };

/**
 * Run the caller's transaction (or join its ambient kernel transaction) and expose its exact live
 * session to enqueue. Await every write before returning. The token cannot be reused or transferred
 * to another kernel, even when that kernel points at the same database.
 */
export async function withSqlFencedOutboxTransaction<T>(
  { kernel, work }: { kernel: FencedSqlKernel; work: (session: SqlFencedOutboxTransaction) => Promise<T> },
): Promise<T> {
  return kernel.transaction(async () => {
    // Capture the scoped executor, not just the kernel, so another async chain can join this exact unit.
    const runInTransaction = AsyncLocalStorage.snapshot();
    let open = true;
    const session: Session = { kernel, async run(write) {
      if (!open) throw new TypeError('enqueue requires a live transaction on this kernel');
      return runInTransaction(write);
    } };
    try { return await work({ [sessionBrand]: session }); } finally { open = false; }
  });
}

export async function runEnqueue<T>(input: {
  kernel: FencedSqlKernel; transaction?: SqlFencedOutboxTransaction | undefined; write: () => Promise<T>;
}): Promise<T> {
  const { kernel, transaction, write } = input;
  if (transaction === undefined) {
    if (kernel.inTransaction()) throw new TypeError('enqueue requires an explicit transaction session inside a caller transaction');
    return kernel.transaction(write);
  }
  const session = transaction?.[sessionBrand];
  if (session?.kernel !== kernel) throw new TypeError('enqueue requires a live transaction on this kernel');
  return session.run(write);
}
