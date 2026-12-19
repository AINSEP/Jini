import type { EnqueueIntent, EnqueueReceipt } from '../ports.js';
import { newRow, replayReceipt } from './enqueue-row.js';
import { assertFencedTable } from './migration.js';

/** The statement operations needed from a synchronous SQLite driver. */
export interface SyncFencedEnqueueSqlite {
  readonly isTransaction?: boolean;
  readonly inTransaction?: boolean;
  prepare(sql: string): {
    run(...values: (string | number)[]): { changes: number | bigint };
    get(...values: string[]): unknown;
  };
}

/** Write to the same table as the async worker, inside a transaction on the supplied handle. */
export function createSyncSqliteFencedEnqueue<E>({ db, table, createId }: {
  db: SyncFencedEnqueueSqlite;
  table: string;
  createId: () => string;
}) {
  assertFencedTable(table);
  const insert = db.prepare(`INSERT INTO "${table}"
    (id, scope, idempotency_key, request_digest, event_json, status, attempts, claim_token, lease_expires_at, next_attempt_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(scope, idempotency_key) DO NOTHING`);
  const lookup = db.prepare(`SELECT event_json FROM "${table}" WHERE scope = ? AND idempotency_key = ?`);
  return ({ intent, nextAttemptAt }: {
    intent: Pick<EnqueueIntent<E>, 'scope' | 'idempotencyKey' | 'event'>;
    nextAttemptAt?: string;
  }): EnqueueReceipt => {
    // Both insertion and replay lookup must see the same transaction snapshot.
    if (!(db.isTransaction ?? db.inTransaction)) throw new Error('Fenced enqueue requires an active SQLite transaction.');
    const row = newRow(intent, createId(), nextAttemptAt);
    const result = insert.run(row.id, row.scope, row.idempotency_key, row.request_digest, row.event_json,
      row.status, row.attempts, row.claim_token, row.lease_expires_at, row.next_attempt_at);
    if (result.changes) return { status: 'inserted' };
    const existing = lookup.get(row.scope, row.idempotency_key) as { event_json: string } | undefined;
    // A conflicting key always has a row in this snapshot unless the host altered the schema.
    if (!existing) throw new Error('Fenced enqueue could not find the existing delivery.');
    return replayReceipt(existing.event_json, row.event_json);
  };
}
