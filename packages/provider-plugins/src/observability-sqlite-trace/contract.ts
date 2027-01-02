/**
 * @file The SQLite surface this plugin drives, the tag columns every row carries, and the
 * record shapes its two ports write through it. A port of its own: provider plugins may not add
 * a dependency for one dev/test plugin, so the host injects `open(path)` (see README's recipe).
 */
import type { AiContentCapture, AiTraceEvent } from '@jini-ai/core/contracts/ai-trace';
import type { OperationAttributes } from '@jini-ai/core/contracts/observability';
import type { ProgramOutcome } from '@jini-ai/core/errors/group';
import type { ErrorOrigin } from '@jini-ai/core/contracts/observability-module';

/** One value a `?` placeholder may bind. SQLite represents booleans as integers. */
export type SqlValue = string | number | bigint | null | Uint8Array;

export type SqliteTraceRow = Readonly<Record<string, unknown>>;

/** One SQLite connection, as this plugin uses it: statements with `?` positional binding. */
export interface SqliteTraceDatabase {
  /** DDL or a connection PRAGMA; no parameters. */
  exec(required: { readonly sql: string }): void | Promise<void>;
  /** Builds an expensive index using a separate connection off the host thread when available. */
  buildIndex?(required: { readonly sql: string }): Promise<void>;
  /** One statement; resolves the number of affected rows. */
  run(required: { readonly sql: string; readonly params?: readonly SqlValue[] }): number | Promise<number>;
  /** One statement; resolves its rows as plain objects. */
  query(required: { readonly sql: string; readonly params?: readonly SqlValue[] }): readonly SqliteTraceRow[] | Promise<readonly SqliteTraceRow[]>;
  /** Runs `work` atomically; a rejection rolls it back.
   * Take the write lock before starting the work. */
  transaction<T>(required: { readonly work: () => T | Promise<T> }): T | Promise<T>;
  /** Releases this connection. Idempotent. */
  close(required: Record<string, never>): void | Promise<void>;
}

export interface OpenSqliteTraceDatabaseOptions {
  /** Set false to hand schema validation to the provider. The opener still enables WAL. */
  readonly validateSchema?: boolean;
}

/** Opens the plugin's own trace file. Bound once by the host; never the application database. */
export type OpenSqliteTraceDatabase = (
  required: { readonly path: string },
  optional?: OpenSqliteTraceDatabaseOptions,
) => SqliteTraceDatabase | Promise<SqliteTraceDatabase>;

/** The tag columns every row of every table carries, from the plugin's settings. */
export interface SqliteTraceTags {
  readonly app: string;
  readonly scenario: string;
  readonly commit: string;
}

/** One span, opened and later finished, from any observability signal. */
export interface SpanStart {
  /** Local test evidence, outside the exported attribute set. */
  readonly testRunName?: string | undefined;
  readonly spanId: string;
  readonly traceId: string | null;
  readonly parentSpanId: string | null;
  readonly kind: string;
  readonly name: string;
  readonly startedAt: number;
  /** A completed span supplied with external IDs must be inserted as a single row. */
  readonly completion?: Pick<SpanEnd, 'endedAt' | 'outcome' | 'failed'>;
  readonly attributes?: OperationAttributes | undefined;
}
export interface SpanEnd {
  /** Final name when routing became known during the span. */
  readonly name?: string;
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
  readonly synthetic?: boolean | undefined;
  /** Save only when no error has this ID; a row already there is left as it is. */
  readonly keepExisting?: boolean | undefined;
  /** A self-test's made-up error: saved marked, with no facts, so no list or count includes it. */
  readonly selfTest?: boolean | undefined;
  readonly errorId: string;
  readonly operation: string;
  readonly label?: string | undefined;
  readonly level?: string | undefined;
  /** Stable machine code for the failure (`rss_guard_restart`), when the reporter has one. */
  readonly code?: string | undefined;
  readonly traceId?: string | undefined;
  readonly spanId?: string | undefined;
  readonly message: string;
  readonly stack?: string | undefined;
  /** Bounded JSON evidence that does not fit an attribute value (guard samples, holder sizes, how a program ended). */
  readonly details?: string | Pick<GuardIncidentRecord, 'holders' | 'samples'> | ProgramOutcome | undefined;
  readonly attributes?: OperationAttributes | undefined;
  readonly occurredAt: number;
  readonly exactSecrets?: readonly string[] | undefined;
  /** Where the error came from. */
  readonly origin?: ErrorOrigin | undefined;
  /** The raw thrown value. Read once for what the error is grouped by, and never stored. */
  readonly thrown?: unknown;
}

/** The process a resource sample came from. One process can host several roles in tests. */
export type TraceProcessRole = 'site-server' | 'daemon' | 'renderer' | 'main' | 'cli-child';

/** What `process.memoryUsage()` reports, or the same fields from a host's own meter. */
export interface ProcessMemoryReading {
  readonly rss: number;
  readonly heapUsed?: number | undefined;
  readonly external?: number | undefined;
  readonly arrayBuffers?: number | undefined;
}

/** One periodic memory reading, tied to the run and turn that were active when it was taken. */
export interface ResourceSampleRecord extends ProcessMemoryReading {
  readonly ts: number;
  readonly role: TraceProcessRole;
  readonly pid: number;
  /** SQLite's own allocation for the trace or app database, when the host can read it. */
  readonly sqliteMemoryUsed?: number | undefined;
  /** One-minute machine load average where available. */
  readonly machineLoad1?: number | undefined;
  /** Processor time per elapsed second, measured in cores. */
  readonly cpuCores?: number | undefined;
  /** Payload bytes the event log holds at this moment, when the host can read them. */
  readonly eventLogRetainedBytes?: number | undefined;
  readonly traceId?: string | null | undefined;
  readonly runId?: string | null | undefined;
  readonly turnId?: string | null | undefined;
}

/** One cap that cut or dropped data. `budget` is a fixed dotted label (`event_log`, `line_reassembly`). */
export interface BudgetRecord {
  readonly budget: string;
  /** Explicit owner for a per-run cut, including cuts reported outside an active span. */
  readonly runId?: string | undefined;
  readonly originalBytes: number;
  readonly keptBytes: number;
  readonly attributes?: OperationAttributes | undefined;
}

/** The biggest memory holders a guard knows about when it restarts: ids and sizes, never message text. */
export interface GuardHolders {
  /** Local conversation correlation. Stored as an alias. */
  readonly openChatId?: string | null | undefined;
  readonly largestMessageBytes?: number | null | undefined;
  readonly eventLogBytes?: number | null | undefined;
}

/** What the host records before an RSS guard restarts the process. */
export interface GuardIncidentRecord {
  readonly code: string;
  /** Specific one-line text; omitted means a line is built from the samples and holders. */
  readonly message?: string | undefined;
  /** The most recent samples, oldest first; the store keeps a bounded tail. */
  readonly samples: readonly ResourceSampleRecord[];
  readonly holders: GuardHolders;
  readonly errorId?: string | undefined;
  readonly traceId?: string | null | undefined;
  readonly spanId?: string | null | undefined;
  readonly attributes?: OperationAttributes | undefined;
}

/** Re-exported so a host reads the event vocabulary from the entry it builds the sink against. */
export type { AiContentCapture, AiTraceEvent };

// A transaction belongs to the connection, including across awaits. Keep other writes
// on that handle out of the transaction. SQLite serializes separate connections.
// Readers also queue here so their queries cannot observe a partially pruned trace.
const tails = new WeakMap<Pick<SqliteTraceDatabase, 'query'>, Promise<void>>();

export function serializeTraceAccess<T>(db: Pick<SqliteTraceDatabase, 'query'>, work: () => T | Promise<T>): Promise<T> {
  const next = (tails.get(db) ?? Promise.resolve()).then(work);
  tails.set(db, next.then(() => undefined, () => undefined));
  return next;
}
