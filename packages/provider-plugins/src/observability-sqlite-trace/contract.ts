/**
 * @file The SQLite surface this plugin drives, the tag columns every row carries, and the
 * record shapes its two ports write through it. A port of its own: provider plugins may not add
 * a dependency for one dev/test plugin, so the host injects `open(path)` (see README's recipe).
 */
import type { AiContentCapture, AiTraceEvent } from '@jini-ai/core/contracts/ai-trace';
import type { OperationAttributes } from '@jini-ai/core/contracts/observability';

/** One value a `?` placeholder may bind. SQLite represents booleans as integers. */
export type SqlValue = string | number | bigint | null | Uint8Array;

export type SqliteTraceRow = Readonly<Record<string, unknown>>;

/** One SQLite connection, as this plugin uses it: statements with `?` positional binding. */
export interface SqliteTraceDatabase {
  /** DDL or a connection PRAGMA; no parameters. */
  exec(required: { readonly sql: string }): void | Promise<void>;
  /** One statement; resolves the number of affected rows. */
  run(required: { readonly sql: string; readonly params?: readonly SqlValue[] }): number | Promise<number>;
  /** One statement; resolves its rows as plain objects. */
  query(required: { readonly sql: string; readonly params?: readonly SqlValue[] }): readonly SqliteTraceRow[] | Promise<readonly SqliteTraceRow[]>;
  /** Runs `work` atomically; a rejection rolls it back. */
  transaction<T>(required: { readonly work: () => T | Promise<T> }): T | Promise<T>;
  /** Releases this connection. Idempotent. */
  close(required: Record<string, never>): void | Promise<void>;
}

/** Opens the plugin's own trace file. Bound once by the host; never the application database. */
export type OpenSqliteTraceDatabase = (
  required: { readonly path: string },
  optional?: Record<string, never>,
) => SqliteTraceDatabase | Promise<SqliteTraceDatabase>;

/** The tag columns every row of every table carries, from the plugin's settings. */
export interface SqliteTraceTags {
  readonly app: string;
  readonly scenario: string;
  readonly commit: string;
}

/** One span, opened and later finished, from any observability signal. */
export interface SpanStart {
  readonly spanId: string;
  readonly traceId: string | null;
  readonly parentSpanId: string | null;
  readonly kind: string;
  readonly name: string;
  readonly startedAt: number;
  readonly attributes?: OperationAttributes | undefined;
}
export interface SpanEnd {
  readonly spanId: string;
  readonly endedAt: number;
  readonly outcome: string;
  readonly failed: boolean;
  readonly attributes?: OperationAttributes | undefined;
  readonly errorType?: string | undefined;
  readonly errorMessage?: string | undefined;
}

/** One reported error, as the observability port's `reportError` received it. */
export interface TraceErrorRecord {
  readonly errorId: string;
  readonly operation: string;
  readonly label?: string | undefined;
  readonly level?: string | undefined;
  readonly traceId?: string | undefined;
  readonly spanId?: string | undefined;
  readonly message: string;
  readonly stack?: string | undefined;
  readonly attributes?: OperationAttributes | undefined;
  readonly occurredAt: number;
  readonly exactSecrets?: readonly string[] | undefined;
}

/** Re-exported so a host reads the event vocabulary from the entry it builds the sink against. */
export type { AiContentCapture, AiTraceEvent };

// A transaction belongs to the connection, including across awaits. Keep other writes
// on that handle out of the transaction. SQLite serializes separate connections.
const tails = new WeakMap<SqliteTraceDatabase, Promise<void>>();

export function serializeTraceAccess<T>(db: SqliteTraceDatabase, work: () => T | Promise<T>): Promise<T> {
  const next = (tails.get(db) ?? Promise.resolve()).then(work);
  tails.set(db, next.then(() => undefined, () => undefined));
  return next;
}
