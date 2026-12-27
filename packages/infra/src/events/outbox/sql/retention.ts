import type { Kysely } from 'kysely';
import { assertFencedTable } from './migration.js';
import type { FencedSqlKernel, RunOwnedTransaction } from './session.js';

type TerminalRow = {
  id: string;
  scope: string;
  status: string;
  lease_expires_at: string;
  next_attempt_at: string;
  resolved_at: string | null;
  evidence_id: string | null;
  unresolved_attempt: number | null;
};

/** Bind only to disposable delivery tables and explicitly selected queue scopes. */
export function createSqlFencedOutboxRetention({ kernel, runOwnedTransaction, disposableTable, scope }: {
  kernel: FencedSqlKernel; runOwnedTransaction: RunOwnedTransaction; disposableTable: string; scope: string;
}) {
  assertFencedTable(disposableTable);
  return {
    async purgeTerminal({ before, dryRun = false }: { before: number; dryRun?: boolean }): Promise<number> {
      const cutoff = new Date(before).toISOString();
      return runOwnedTransaction(async () => {
        // Match the worker's lock on Postgres, including replays and retries for this scope.
        await kernel.lockKey(JSON.stringify(['fenced-outbox', disposableTable, scope]));
        return kernel.run(db => purge({ db, table: disposableTable, scope, cutoff, dryRun }));
      });
    },
  };
}


async function purge({ db, table, scope, cutoff, dryRun }: {
  db: Kysely<unknown>; table: string; scope: string; cutoff: string; dryRun: boolean;
}): Promise<number> {
  const typed = db.withTables<Record<string, TerminalRow>>();
  const expired = typed.selectFrom(table).select('id').where('scope', '=', scope)
    .where('status', 'in', ['delivered', 'denied', 'failed'])
    // A fenced worker only settles a row before its lease expires.
    .where('lease_expires_at', '<', cutoff).where('next_attempt_at', '<', cutoff)
    .where('resolved_at', 'is', null).where('evidence_id', 'is', null).where('unresolved_attempt', 'is', null);
  // Measure through the same cutoff and status query as the sweep.
  if (dryRun) {
    const count = await expired.clearSelect().select(eb => eb.fn.countAll().as('count')).executeTakeFirstOrThrow();
    return Number(count.count);
  }
  const result = await typed.deleteFrom(table).where('id', 'in', expired).executeTakeFirst();
  return Number(result.numDeletedRows);
}
