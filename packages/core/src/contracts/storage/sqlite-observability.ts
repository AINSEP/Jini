import type { DbQueryTrackingOutcome, ObservabilityPort } from '../observability.js';
import { runInTracker, settleTracker, startTrackedLifecycle } from '../../errors/idioms.js';
import type { SqliteDb, SqliteSyncTransaction } from './sqlite.js';

const OBSERVED_SQLITE = Symbol('observed sqlite');
const STATEMENT_METHODS: ReadonlySet<string> = new Set(['all', 'get', 'iterate', 'run']);

export type NativeSqliteObservability = Pick<ObservabilityPort, 'trackDbQuery'>;
type QueryLabel = Pick<DbQueryTrackingOutcome, 'operation' | 'table'>;
type ObserveQuery = <Value>(required: { label: QueryLabel; work: () => Value }) => Value;

function queryLabel({ source, tables }: { source: string; tables: readonly string[] }): QueryLabel {
  const operation = /^\s*(SELECT|INSERT|UPDATE|DELETE|REPLACE)\b/i.exec(source)?.[1]?.toLowerCase() ?? 'statement';
  const table = /\b(?:FROM|INTO|UPDATE)\s+([a-z_][\w]*)\b/i.exec(source)?.[1]?.toLowerCase();
  return table !== undefined && tables.includes(table) ? { operation, table } : { operation };
}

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

function queryObserver(observability: NativeSqliteObservability): ObserveQuery {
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

function boundMember(target: object, property: PropertyKey): unknown {
  const value: unknown = Reflect.get(target, property, target);
  return typeof value === 'function' ? value.bind(target) : value;
}

function observedStatement<Statement extends object>(
  { statement, label, observe }: { statement: Statement; label: QueryLabel; observe: ObserveQuery },
): Statement {
  return new Proxy(statement, {
    get(target, property) {
      const member = boundMember(target, property);
      if (typeof property !== 'string' || !STATEMENT_METHODS.has(property) || typeof member !== 'function') return member;
      return (...args: unknown[]) => observe({ label, work: () => Reflect.apply(member, target, args) });
    },
  });
}

function observedTransaction<Args extends unknown[], Value>(
  { transaction, observe }: { transaction: SqliteSyncTransaction<Args, Value>; observe: ObserveQuery },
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

/** Observe a borrowed sync connection at its statement and outer transaction boundaries. */
export function observeNativeSqlite(
  { db, tables }: { db: SqliteDb; tables: readonly string[] },
  { observability }: { observability?: NativeSqliteObservability | undefined } = {},
): SqliteDb {
  if (!observability || Reflect.get(db, OBSERVED_SQLITE) === true) return db;
  const query = queryObserver(observability);
  let inTransaction = false;
  const observeStatement: ObserveQuery = ({ label, work }) => inTransaction ? work() : query({ label, work });
  const observeTransaction: ObserveQuery = ({ label, work }) => {
    if (inTransaction) return work();
    // A synchronous transaction owns its nested statement work, including rollback and lock modes.
    inTransaction = true;
    try { return query({ label, work }); } finally { inTransaction = false; }
  };
  return new Proxy(db, {
    get(target, property) {
      if (property === OBSERVED_SQLITE) return true;
      if (property === 'prepare') return (source: string) => {
        const label = queryLabel({ source, tables });
        const statement = target.prepare(source);
        return observedStatement({ statement, label, observe: observeStatement });
      };
      if (property === 'transaction') return <Args extends unknown[], Value>(body: (...args: Args) => Value) =>
        observedTransaction({ transaction: target.transaction(body), observe: observeTransaction });
      return boundMember(target, property);
    },
  });
}
