/** Query timing for the SQLite kernel. One record per connection's kernel, so turning it on later
 * reaches everyone already holding that kernel. */
import { isNoopObservabilityPort, type ObservabilityPort } from "@jini-ai/core/contracts/observability";
import {
  isObservedSqlite, sqliteObservedQueryLabel, sqliteQueryObserver, observeSqliteRows,
  type NativeSqliteObservability, type SqliteClient, type SqliteQueryObserver,
} from "@jini-ai/core/contracts/storage";
import type { SqliteStatement } from "kysely";

export interface SqliteObservationOptions {
  /** Times each statement, `BEGIN` and `COMMIT`. Absent means nothing is wrapped. */
  readonly observability?: NativeSqliteObservability | undefined;
  /** Lower-case table names a record may carry. A table outside this list is left out. */
  readonly tables?: readonly string[] | undefined;
}

export interface SqliteObservation {
  port: NativeSqliteObservability | undefined;
  observe: SqliteQueryObserver | undefined;
  tables: readonly string[];
}

export const unobserved = (): SqliteObservation => ({ port: undefined, observe: undefined, tables: [] });

/**
 * Applies a caller's options to the connection's shared record. Kernels are memoized per connection,
 * so a later caller cannot get its own: the first port turns timing on for the whole kernel, calls
 * without one keep it, table lists add up, and a second, different port is refused. The disabled
 * port (`createNoopObservabilityPort`) counts as none.
 * @throws {Error} When the connection is already timed by another port.
 */
export function attachSqliteObservation(
  { observation }: { observation: SqliteObservation },
  { observability, tables }: SqliteObservationOptions = {},
): void {
  if (tables) observation.tables = [...new Set([...observation.tables, ...tables])];
  if (!observability || observability === observation.port) return;
  // A switched-off port must cost nothing and must not block a real one that follows.
  if (isNoopObservabilityPort(observability as ObservabilityPort)) return;
  if (observation.port) throw new Error("This SQLite connection's kernel is already timed by a different observability port.");
  observation.port = observability;
  observation.observe = sqliteQueryObserver(observability);
}

/** The statement, timed; unchanged when timing is off or the connection already records it. */
export function timedSqliteStatement(
  { statement, client, observation, source }: {
    statement: SqliteStatement; client: SqliteClient; observation: SqliteObservation; source: string;
  },
): SqliteStatement {
  const { observe, tables, port } = observation;
  if (!observe || !port || isObservedSqlite({ db: client })) return statement;
  const label = sqliteObservedQueryLabel({ source, tables });
  return {
    reader: statement.reader,
    all: parameters => observe({ label, work: () => statement.all(parameters) }),
    run: parameters => observe({ label, work: () => statement.run(parameters) }),
    iterate: parameters => observeSqliteRows({ label, work: () => statement.iterate(parameters), observability: port }),
  };
}

/** Runs `BEGIN` or `COMMIT`, timed. Timed even on an observed connection, which never records `exec`. */
export function execSqliteControl(
  { client, observation, source, operation }: {
    client: SqliteClient; observation: SqliteObservation; source: string; operation: "begin" | "commit";
  },
): void {
  const { observe } = observation;
  if (!observe) { client.exec(source); return; }
  observe({ label: { operation }, work: () => client.exec(source) });
}
