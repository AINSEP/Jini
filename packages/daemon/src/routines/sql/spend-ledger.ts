import type { SqliteDb } from '@jini-ai/core/contracts/storage';
import { spendStateError, type RoutineSpendLedger, type RoutineSpendReservation } from '../spending.js';

type Total = { total: number };
type Settlement = Parameters<RoutineSpendLedger['settle']>[0];
type Release = Parameters<RoutineSpendLedger['release']>[0];

export function createSqliteRoutineSpendLedger({ db, scope }: { db: SqliteDb; scope: string }): RoutineSpendLedger {
  const amountExpression = "coalesce(sum(CASE state WHEN 'settled' THEN amount_micros ELSE reserved_micros END),0)";
  const counted = "FROM jini_routine_spends WHERE scope=? AND routine_id=? AND currency=? AND state!='released'";
  const totalForRun = db.prepare<[string, string, string, string], Total>(
    `SELECT ${amountExpression} AS total ${counted} AND run_id=?`,
  );
  const totalForPeriod = db.prepare<[string, string, string, number, number], Total>(
    `SELECT ${amountExpression} AS total ${counted} AND created_at>=? AND created_at<?`,
  );
  const insert = db.prepare(`INSERT INTO jini_routine_spends
    (scope,spend_id,routine_id,run_id,tool_id,quote_id,reserved_micros,currency,decision,state,created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
  const settle = db.prepare(`UPDATE jini_routine_spends SET amount_micros=?, settled_at=?, state='settled'
    WHERE scope=? AND spend_id=? AND run_id=? AND state IN ('reserved','needs-review')`);
  const release = db.prepare(`UPDATE jini_routine_spends SET settled_at=?, state='released'
    WHERE scope=? AND spend_id=? AND run_id=? AND state IN ('reserved','needs-review')`);
  const resolved = db.prepare<[string, string, string], { state: string; amount: number | null }>(
    'SELECT state,amount_micros AS amount FROM jini_routine_spends WHERE scope=? AND spend_id=? AND run_id=?',
  );
  const reconcile = db.prepare("UPDATE jini_routine_spends SET state='needs-review' WHERE scope=? AND run_id=? AND state='reserved'");

  function priorSpend(row: RoutineSpendReservation, { period }: NonNullable<Parameters<RoutineSpendLedger['reserve']>[1]>): number {
    const key = [scope, row.routineId, row.currency] as const;
    const total = 'runId' in period
      ? totalForRun.get(...key, period.runId)
      : totalForPeriod.get(...key, period.start, period.end);
    return total!.total;
  }

  const reserve = db.transaction<Parameters<RoutineSpendLedger['reserve']>, number | undefined>((row, cap) => {
    const prior = cap === undefined ? 0 : priorSpend(row, cap);
    const blocked = cap !== undefined && prior > cap.amount - row.amount;
    insert.run(scope, row.spendId, row.routineId, row.runId, row.toolId, row.quoteId, row.amount, row.currency,
      blocked ? 'cap-reached' : row.decision, blocked ? 'released' : 'reserved', row.at);
    return blocked ? prior : undefined;
  });

  function settleReservation({ spendId, runId, amount, at }: Settlement): void {
    const result = settle.run(amount, at, scope, spendId, runId);
    if (result.changes) return;
    const row = resolved.get(scope, spendId, runId);
    // Hosts can resubmit the same provider receipt after a lost transport response.
    if (row?.state === 'settled' && row.amount === amount) return;
    throw spendStateError();
  }

  function releaseReservation({ spendId, runId, at }: Release): void {
    const result = release.run(at, scope, spendId, runId);
    // An identical no-charge release can be safely retried.
    if (result.changes || resolved.get(scope, spendId, runId)?.state === 'released') return;
    throw spendStateError();
  }

  return {
    // Acquire the write lock before reading totals so two connections cannot both admit a charge.
    reserve: (...args) => reserve.immediate(...args),
    settle: settleReservation,
    release: releaseReservation,
    reconcile: runId => { reconcile.run(scope, runId); },
  };
}
