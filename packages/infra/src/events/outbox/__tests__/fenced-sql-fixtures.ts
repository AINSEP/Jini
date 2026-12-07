import { randomUUID } from 'node:crypto';
import { type KyselyKernel, withOwnedKernelTransaction } from '@jini-ai/db/kernel';
import { executeDdl, sourceChecksum } from '@jini-ai/db/migrate';
import { createSqlFencedOutbox, createSqlFencedOutboxMigration, createSqlFencedOutboxUncertaintyMigration } from '../sql/index.js';

export function sqlStore<E>(kernel: KyselyKernel<unknown>, table: string): ReturnType<typeof createSqlFencedOutbox<E>> {
  return createSqlFencedOutbox<E>({ kernel, table, createId: randomUUID,
    runOwnedTransaction: work => withOwnedKernelTransaction({ kernel, work }) });
}

export function sqlMigrations(table: string): ReturnType<typeof createSqlFencedOutboxMigration<KyselyKernel<unknown>>>[] {
  const deps = { table, executeDdl, sourceChecksum };
  return [createSqlFencedOutboxMigration(deps), createSqlFencedOutboxUncertaintyMigration(deps)];
}
