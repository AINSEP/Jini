import type { DbQueryTrackingOutcome, ObservabilityPort } from '../observability.js';
import { runInTracker, settleTracker, startTrackedLifecycle } from '../../errors/idioms.js';
import { sqliteObservedQueryLabel, type SqliteQueryLabel } from './sqlite-query-label.js';
import type { SqliteDb, SqliteSyncTransaction } from './sqlite.js';

// Registered globally: two installed copies of this package must still recognise each other's wrapper.
const OBSERVED_SQLITE = Symbol.for('jini.observed-sqlite');
const STATEMENT_METHODS: ReadonlySet<string> = new Set(['all', 'get', 'iterate', 'run']);

export type NativeSqliteObservability = Pick<ObservabilityPort, 'trackDbQuery'>;
/** Runs `work` as one recorded query. */
export type SqliteQueryObserver = <Value>(required: { label: SqliteQueryLabel; work: () => Value }) => Value;

class SqliteTrackingError extends Error {
  readonly code: string = 'sqlite_operation_failed';
  constructor() { super('SQLite operation failed'); }
}

function sqliteTrackingError(error: unknown): Error {
  // Preserve driver codes across the telemetry boundary without forwarding its message, stack, or cause.
  const driver = error as { code?: unknown; errcode?: unknown } | null | undefined;
  const safe = new SqliteTrackingError();
  const code = driver?.code;
  const errcode = driver?.errcode;
  if (typeof code === 'string' && /^(?:ERR_SQLITE_ERROR|SQLITE_[A-Z0-9_]{1,64})$/.test(code)) {
    Object.assign(safe, { code });
  }
  if (typeof errcode === 'number' && Number.isSafeInteger(errcode) && errcode >= 0) {
    Object.assign(safe, { errcode });
  }
  return safe;
}

/** Times work against the port. A failing port never changes the work's result, and a driver error
 * reaches the port as its codes only. */
export function sqliteQueryObserver(observability: NativeSqliteObservability): SqliteQueryObserver {
  return ({ label, work }) => {
    const tracker = startTrackedLifecycle({ start: () => observability.trackDbQuery({ system: 'sqlite' }) });
    if (!tracker) return work();
    let outcome: DbQueryTrackingOutcome = label;
    try { return runInTracker({ tracker, work }); }
    catch (error) {
      // Native driver errors can echo SQL or values. Track the failed outcome and propagate the original.
      outcome = { ...label, error: sqliteTrackingError(error) };
      throw error;
    } finally { settleTracker({ end: () => tracker.end(outcome) }); }
  };
}

/** Keep the query open from its first pull through exhaustion, return, or failure. */
export function* observeSqliteRows<Row>({ label, work, observability }: {
  label: SqliteQueryLabel; work: () => Iterable<Row>; observability: NativeSqliteObservability;
}): Generator<Row> {
  const tracker = startTrackedLifecycle({ start: () => observability.trackDbQuery({ system: 'sqlite' }) });
  if (!tracker) { yield* work(); return; }
  let outcome: DbQueryTrackingOutcome = label;
  try {
    const iterator = runInTracker({ tracker, work: () => work()[Symbol.iterator]() });
    yield* {
      [Symbol.iterator]: () => ({
        next: () => runInTracker({ tracker, work: () => iterator.next() }),
        return: (): IteratorResult<Row> => runInTracker({ tracker, work: () => iterator.return?.() ?? { done: true, value: undefined } }),
      }),
    };
  } catch (error) {
    outcome = { ...label, error: sqliteTrackingError(error) };
    throw error;
  } finally {
    settleTracker({ end: () => tracker.end(outcome) });
  }
}

function boundMember(target: object, property: PropertyKey): unknown {
  const value: unknown = Reflect.get(target, property, target);
  return typeof value === 'function' ? value.bind(target) : value;
}

function observedStatement<Statement extends object>(
  { statement, label, observe, observeRows }: {
    statement: Statement; label: SqliteQueryLabel; observe: SqliteQueryObserver;
    observeRows: (required: { label: SqliteQueryLabel; work: () => Iterable<unknown> }) => Iterable<unknown>;
  },
): Statement {
  return new Proxy(statement, {
    get(target, property) {
      const member = boundMember(target, property);
      if (typeof property !== 'string' || !STATEMENT_METHODS.has(property) || typeof member !== 'function') return member;
      if (property === 'iterate') return (...args: unknown[]) => observeRows({ label, work: () => Reflect.apply(member, target, args) });
      return (...args: unknown[]) => observe({ label, work: () => Reflect.apply(member, target, args) });
    },
  });
}

function observedTransaction<Args extends unknown[], Value>(
  { transaction, observe }: { transaction: SqliteSyncTransaction<Args, Value>; observe: SqliteQueryObserver },
): SqliteSyncTransaction<Args, Value> {
  const label = { operation: 'transaction' };
  const call = (...args: Args): Value => observe({ label, work: () => transaction(...args) });
  // Some drivers pin mode methods as non-configurable properties. Wrap the callables, not those properties.
  return Object.assign(call, {
    deferred: (...args: Args): Value => observe({ label, work: () => transaction.deferred(...args) }),
    immediate: (...args: Args): Value => observe({ label, work: () => transaction.immediate(...args) }),
    exclusive: (...args: Args): Value => observe({ label, work: () => transaction.exclusive(...args) }),
  });
}

/** True for a connection {@link observeNativeSqlite} already wrapped, whose statements are recorded. */
export function isObservedSqlite({ db }: { db: object }): boolean {
  return Reflect.get(db, OBSERVED_SQLITE) === true;
}

/** Observe a borrowed sync connection at its statement and outer transaction boundaries. */
export function observeNativeSqlite(
  { db, tables }: { db: SqliteDb; tables: readonly string[] },
  { observability }: { observability?: NativeSqliteObservability | undefined } = {},
): SqliteDb {
  if (!observability || isObservedSqlite({ db })) return db;
  const port = observability;
  const query = sqliteQueryObserver(port);
  let inTransaction = false;
  const observeStatement: SqliteQueryObserver = ({ label, work }) => inTransaction ? work() : query({ label, work });
  const observeTransaction: SqliteQueryObserver = ({ label, work }) => {
    if (inTransaction) return work();
    // A synchronous transaction owns its nested statement work, including rollback and lock modes.
    inTransaction = true;
    try { return query({ label, work }); } finally { inTransaction = false; }
  };
  function* observeRows({ label, work }: { label: SqliteQueryLabel; work: () => Iterable<unknown> }) {
    // A synchronous transaction owns its nested statements, including lazily pulled rows.
    if (inTransaction) yield* work();
    else yield* observeSqliteRows({ label, work, observability: port });
  }
  return new Proxy(db, {
    get(target, property) {
      if (property === OBSERVED_SQLITE) return true;
      if (property === 'prepare') return (source: string) => {
        const label = sqliteObservedQueryLabel({ source, tables });
        const statement = target.prepare(source);
        return observedStatement({ statement, label, observe: observeStatement, observeRows });
      };
      if (property === 'transaction') return <Args extends unknown[], Value>(body: (...args: Args) => Value) =>
        observedTransaction({ transaction: target.transaction(body), observe: observeTransaction });
      return boundMember(target, property);
    },
  });
}
