import { sql, type Kysely } from 'kysely';
import { canComplete, cancelStatus, completionUncertainty, resolvedStatus, uncertaintyLimit } from '../fenced-state.js';
import type {
  CancelWhereInput, Completion, EnqueueIntent, EnqueueReceipt, Fence, FencedClaim,
  FencedOutboxControlPort, FencedOutboxStatus, ListUncertainInput, ResolveUncertainInput, UncertainRow,
} from '../ports.js';
import { newRow, replayReceipt } from './enqueue-row.js';
import { assertFencedTable } from './migration.js';
import { runEnqueue, type FencedSqlKernel, type RunOwnedTransaction, type SqlFencedOutboxTransaction } from './session.js';

export {
  createSqlFencedOutboxMigration, createSqlFencedOutboxUncertaintyMigration, createSqlFencedOutboxAttemptJournalMigration,
} from './migration.js';
export { createSyncSqliteFencedEnqueue, type SyncFencedEnqueueSqlite } from './sqlite-enqueue.js';
export { withSqlFencedOutboxTransaction, type SqlFencedOutboxTransaction } from './session.js';
export { createSqlFencedOutboxRetention } from './retention.js';

type StoredRow = {
  id: string; scope: string; idempotency_key: string; request_digest: string; event_json: string;
  status: FencedOutboxStatus; attempts: number; claim_token: string; lease_expires_at: string;
  next_attempt_at: string; suppressed: number; evidence_id: string | null; resolved_at: string | null; unresolved_attempt: number | null;
};
type Db = Kysely<Record<string, StoredRow>>;
type SqlEnqueueIntent<E> = EnqueueIntent<E> & { availableAt?: string };
type StoreDeps = {
  kernel: FencedSqlKernel; runOwnedTransaction: RunOwnedTransaction; table: string; createId: () => string;
  /** Enable after applying the attempt journal migration. */
  journalAttempts?: boolean;
  /** Let the host schedule recovery separately from delivery polling. */
  expiredLeaseRecovery?: 'automatic' | 'manual';
};
type Store<E> = FencedOutboxControlPort<E> & {
  enqueueWithReceipt(required: { intent: SqlEnqueueIntent<E> }, optional?: { transaction?: SqlFencedOutboxTransaction }): Promise<EnqueueReceipt>;
  /** Claim still rechecks readiness and acquires a scoped fence. */
  listDueScopes(input: { nowIso: string; limit: number }): Promise<readonly string[]>;
  recoverExpiredLeases(input: RecoverInput): Promise<number>;
};
type Scope = { scope: string };
type RowId = Scope & { id: string };
type ClaimInput = Scope & { nowIso: string; batchSize: number; claimLeaseMs: number };
type RecoverInput = Scope & { nowIso: string; limit: number };

function toItem<E>(row: StoredRow): UncertainRow<E> {
  return { id: row.id, scope: row.scope, idempotencyKey: row.idempotency_key, attempts: row.attempts,
    event: JSON.parse(row.event_json) as E, ...(row.evidence_id === null ? {} : { evidenceId: row.evidence_id }),
    ...(row.resolved_at === null ? {} : { resolvedAt: row.resolved_at }),
    ...(row.unresolved_attempt === null ? {} : { unresolvedAttempt: row.unresolved_attempt }) };
}

function toClaim<E>(row: StoredRow): FencedClaim<E> {
  const { id, scope, idempotencyKey, attempts, event, unresolvedAttempt } = toItem<E>(row);
  return { id, scope, idempotencyKey, attempts, event, claimToken: row.claim_token, leaseExpiresAt: row.lease_expires_at,
    ...(unresolvedAttempt === undefined ? {} : { unresolvedAttempt }) };
}

function initialAvailability(availableAt: string | undefined): string | undefined {
  if (availableAt === undefined) return undefined;
  const milliseconds = Date.parse(availableAt);
  // The SQL comparison is chronological only for canonical UTC timestamps.
  if (!Number.isFinite(milliseconds) || new Date(milliseconds).toISOString() !== availableAt) {
    throw new TypeError('availableAt must be a canonical ISO timestamp');
  }
  return availableAt;
}

function completionValues(row: StoredRow, completion: Completion): Partial<StoredRow> & Pick<StoredRow, 'status'> {
  const pending = completion.status === 'pending';
  const unresolved = completionUncertainty({ from: row.status, attempts: row.attempts,
    unresolvedAttempt: row.unresolved_attempt ?? undefined, completion });
  return { status: completion.status, unresolved_attempt: unresolved ?? null,
    attempts: pending && row.status === 'leased' ? row.attempts - 1 : row.attempts,
    next_attempt_at: pending ? completion.nextAttemptAt : row.next_attempt_at };
}

async function insert<E>(db: Db, table: string, intent: SqlEnqueueIntent<E>, id: string): Promise<EnqueueReceipt> {
  // The unique index arbitrates across connections; never overwrite the winning row on replay.
  // The shared row defaults older callers to immediate availability.
  const row = newRow(intent, id, initialAvailability(intent.availableAt));
  const inserted = await db.insertInto(table).values(row)
    .onConflict(conflict => conflict.columns(['scope', 'idempotency_key']).doNothing()).returning('id').executeTakeFirst();
  if (inserted) return { status: 'inserted' };
  const replay = await db.selectFrom(table).select('event_json').where('scope', '=', intent.scope)
    .where('idempotency_key', '=', intent.idempotencyKey).executeTakeFirstOrThrow();
  return replayReceipt(replay.event_json, row.event_json);
}

/**
 * Durable fenced outbox over a borrowed kernel. Migrate before use, inject fresh unique IDs/tokens,
 * and pass JSON-serializable events and canonical ISO timestamps. No connection or driver is opened.
 * Bind `runOwnedTransaction` to the same kernel's owned transaction helper, not `kernel.transaction`.
 */
export function createSqlFencedOutbox<E>(deps: StoreDeps): Store<E> {
  assertFencedTable(deps.table);
  return new SqlFencedOutbox<E>(deps);
}

class SqlFencedOutbox<E> implements Store<E> {
  constructor(private readonly deps: StoreDeps) {}

  async enqueueWithReceipt({ intent }: { intent: SqlEnqueueIntent<E> }, { transaction }: { transaction?: SqlFencedOutboxTransaction } = {}): Promise<EnqueueReceipt> {
    const { kernel, runOwnedTransaction, table, createId } = this.deps;
    return runEnqueue({ kernel, runOwnedTransaction, transaction,
      write: db => insert(db.withTables<Record<string, StoredRow>>(), table, intent, createId()) });
  }

  // Unlocked read. Each half is answered from its own (scope, status, time) index.
  async nextDueAt({ scopes }: { scopes: readonly string[] }): Promise<string | null> {
    if (scopes.length === 0) return null;
    const rows = await this.#run(db => {
      const pending = db.selectFrom(this.deps.table).select(eb => eb.fn.min<string | null>('next_attempt_at').as('at'))
        .where('scope', 'in', scopes).where('status', '=', 'pending');
      // Delivery polling must not wake continuously for leases owned by a separate recovery loop.
      if (this.deps.expiredLeaseRecovery === 'manual') return pending.execute();
      return pending.unionAll(db.selectFrom(this.deps.table)
        .select(eb => eb.fn.min<string | null>('lease_expires_at').as('at'))
        .where('scope', 'in', scopes).where('status', 'in', ['leased', 'dispatching'])).execute();
    });
    return rows.map(row => row.at).filter((at): at is string => at !== null).sort()[0] ?? null;
  }

  async claimReady(input: ClaimInput): Promise<readonly FencedClaim<E>[]> {
    return this.#mutate(input, async db => {
      const rows = await db.selectFrom(this.deps.table).selectAll().where('scope', '=', input.scope)
        .where('status', '=', 'pending').where('next_attempt_at', '<=', input.nowIso)
        .orderBy('next_attempt_at').orderBy('id').limit(Math.max(0, input.batchSize)).execute();
      const lease = new Date(Date.parse(input.nowIso) + input.claimLeaseMs).toISOString();
      const claimed: FencedClaim<E>[] = [];
      for (const row of rows) {
        const update = { status: 'leased' as const, claim_token: this.deps.createId(), lease_expires_at: lease, attempts: row.attempts + 1 };
        await this.#transition(db, row, update, input.nowIso);
        claimed.push(toClaim<E>({ ...row, ...update }));
      }
      return claimed;
    });
  }

  async listDueScopes({ nowIso, limit }: { nowIso: string; limit: number }): Promise<readonly string[]> {
    const rows = await this.#run(db => db.selectFrom(this.deps.table).select('scope')
      .where('status', '=', 'pending').where('next_attempt_at', '<=', nowIso).groupBy('scope')
      .orderBy(eb => eb.fn.min('next_attempt_at')).orderBy('scope').limit(Math.max(0, limit)).execute());
    return rows.map(row => row.scope);
  }

  async recoverExpired(input: RecoverInput): Promise<number> {
    if (this.deps.expiredLeaseRecovery === 'manual') return 0;
    return this.recoverExpiredLeases(input);
  }

  async recoverExpiredLeases(input: RecoverInput): Promise<number> {
    return this.#mutate(input, async db => {
      const rows = await db.selectFrom(this.deps.table).selectAll().where('scope', '=', input.scope)
        .where('status', 'in', ['leased', 'dispatching']).where('lease_expires_at', '<=', input.nowIso)
        .orderBy('lease_expires_at').orderBy('id').limit(Math.max(0, input.limit)).execute();
      for (const row of rows) {
        const values = row.status === 'leased' ? { status: 'pending' as const } : completionValues(row, { status: 'uncertain' });
        await this.#transition(db, row, values, input.nowIso);
      }
      return rows.length;
    });
  }

  async beginDispatch(input: Fence): Promise<boolean> {
    return this.#mutate(input, async db => {
      const row = await this.#fenced(db, input);
      if (row?.status !== 'leased') return false;
      await this.#transition(db, row, { status: 'dispatching' }, input.nowIso);
      return true;
    });
  }

  async complete(input: Fence & { completion: Completion }): Promise<boolean> {
    return this.#mutate(input, async db => {
      const row = await this.#fenced(db, input);
      const { completion } = input;
      if (!row || !canComplete({ from: row.status, to: completion.status })) return false;
      await this.#transition(db, row, completionValues(row, completion), input.nowIso);
      return true;
    });
  }

  async listUncertain({ scope, limit, afterId }: ListUncertainInput): Promise<readonly UncertainRow<E>[]> {
    const bounded = uncertaintyLimit(limit);
    return this.#run(async db => {
      const scoped = db.selectFrom(this.deps.table).selectAll().where('scope', '=', scope).where('status', '=', 'uncertain');
      const page = afterId === undefined ? scoped : scoped.where('id', '>', afterId);
      return (await page.orderBy('id').limit(bounded).execute()).map(toItem<E>);
    });
  }

  async resolveUncertain(input: ResolveUncertainInput): Promise<boolean> {
    return this.#mutate(input, async db => {
      const row = await this.#get(db, input);
      if (row?.status !== 'uncertain') return false;
      if (input.expectedAttempt !== undefined && row.attempts !== input.expectedAttempt) return false;
      const status = resolvedStatus({ ...input, suppressed: row.suppressed === 1 });
      await this.#update(db, row, { status, evidence_id: input.evidenceId, resolved_at: input.nowIso, unresolved_attempt: null,
        next_attempt_at: status === 'pending' ? input.nowIso : row.next_attempt_at });
      return true;
    });
  }

  async cancel(input: RowId): Promise<boolean> {
    return this.#mutate(input, async db => {
      const row = await this.#get(db, input);
      return row === undefined ? false : this.#suppress(db, row);
    });
  }

  async cancelWhere({ scope, match }: CancelWhereInput<E>): Promise<number> {
    return this.#mutate({ scope }, async db => {
      const rows = await db.selectFrom(this.deps.table).selectAll().where('scope', '=', scope)
        .where('status', 'in', ['pending', 'leased', 'dispatching', 'uncertain']).where('suppressed', '=', 0).execute();
      const matches = rows.filter(row => match(toItem<E>(row)));
      for (const row of matches) await this.#suppress(db, row);
      return matches.length;
    });
  }

  async #suppress(db: Db, row: StoredRow): Promise<boolean> {
    const status = cancelStatus({ status: row.status, suppressed: row.suppressed === 1 });
    if (status === undefined) return false;
    await this.#update(db, row, { status, suppressed: 1 });
    return true;
  }

  #run<T>(operation: (db: Db) => Promise<T>): Promise<T> {
    return this.deps.kernel.run(db => operation(db.withTables<Record<string, StoredRow>>()));
  }

  async #mutate<T>({ scope }: Scope, operation: (db: Db) => Promise<T>): Promise<T> {
    const { kernel, runOwnedTransaction, table } = this.deps;
    // A worker must never dispatch from an uncommitted fence in a caller's transaction.
    return runOwnedTransaction(async () => {
      // SQLite takes its write lock on BEGIN; Postgres takes a transaction advisory lock per table/scope.
      await kernel.lockKey(JSON.stringify(['fenced-outbox', table, scope]));
      return this.#run(operation);
    });
  }

  #get(db: Db, input: RowId): Promise<StoredRow | undefined> {
    return db.selectFrom(this.deps.table).selectAll().where('scope', '=', input.scope)
      .where('id', '=', input.id).executeTakeFirst();
  }

  #fenced(db: Db, input: Fence): Promise<StoredRow | undefined> {
    return db.selectFrom(this.deps.table).selectAll().where('scope', '=', input.scope).where('id', '=', input.id)
      .where('claim_token', '=', input.claimToken).where('lease_expires_at', '>', input.nowIso).executeTakeFirst();
  }

  async #transition(
    db: Db, row: StoredRow, values: Partial<StoredRow> & Pick<StoredRow, 'status'>, atIso: string,
  ): Promise<void> {
    await this.#update(db, row, values);
    // Pre-journal hosts keep the same storage contract. A failed journal write rolls back the fence.
    if (!this.deps.journalAttempts) return;
    const attempt = values.status === 'leased' ? values.attempts ?? row.attempts : row.attempts;
    const table = sql.table(`${this.deps.table}_attempts`);
    await sql`INSERT INTO ${table} (scope, outbox_id, attempt, claim_token, from_status, to_status, at_iso)
      VALUES (${row.scope}, ${row.id}, ${attempt}, ${values.claim_token ?? row.claim_token}, ${row.status}, ${values.status}, ${atIso})`.execute(db);
  }

  async #update(db: Db, row: RowId, values: Partial<StoredRow>): Promise<void> {
    await db.updateTable(this.deps.table).set(values).where('scope', '=', row.scope).where('id', '=', row.id).execute();
  }
}
