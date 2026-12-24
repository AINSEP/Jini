import { orFallbackSync } from '@jini-ai/core/errors/idioms';
import type { ObservabilityPort } from '@jini-ai/core/contracts/observability';

export type SqliteTraceFailureKind =
  | 'migration_failed' | 'database_corrupt' | 'disk_full' | 'busy_locked' | 'constraint' | 'unknown';

export interface SqliteTraceFailureFields {
  readonly kind: SqliteTraceFailureKind;
  readonly 'db.sqlite.error_code': string | number;
}

export interface SqliteTraceDiagnostic {
  readonly error: unknown;
  readonly kind?: SqliteTraceFailureKind;
  readonly 'db.sqlite.error_code'?: string | number;
}

export type SqliteTraceFailureObservability = Pick<ObservabilityPort, 'trackOperation' | 'reportError'>;
type Phase = 'open' | 'migration' | 'launch' | 'crash' | 'batch' | 'record' | 'retention' | 'clear' | 'close';

const numericKinds: ReadonlyMap<number, SqliteTraceFailureKind> = new Map([
  [5, 'busy_locked'], [6, 'busy_locked'], [11, 'database_corrupt'],
  [13, 'disk_full'], [19, 'constraint'], [26, 'database_corrupt'],
]);
const symbolicKinds: ReadonlyMap<string, SqliteTraceFailureKind> = new Map([
  ['BUSY', 'busy_locked'], ['LOCKED', 'busy_locked'], ['CORRUPT', 'database_corrupt'],
  ['FULL', 'disk_full'], ['CONSTRAINT', 'constraint'], ['NOTADB', 'database_corrupt'],
]);

const descriptions: Record<SqliteTraceFailureKind, string> = {
  migration_failed: 'schema migration failed',
  database_corrupt: 'trace database is corrupt or is not a SQLite database',
  disk_full: 'trace database is out of space',
  busy_locked: 'trace database is busy or locked',
  constraint: 'a trace database constraint was violated',
  unknown: 'an unclassified error occurred',
};

const operations: Record<Phase, string> = {
  open: 'open the database',
  migration: 'prepare the schema',
  launch: 'record the launch',
  crash: 'import a saved crash',
  batch: 'commit a batch',
  record: 'save a record',
  retention: 'apply retention',
  clear: 'clear the trace',
  close: 'close the database',
};

const NOT_A_TRACE_FILE = 'sqlite_trace_not_a_trace_file';
const NOT_A_TRACE_FILE_TEXT = `SQLite trace refused the file: it holds tables but none of the trace store's own, so it looks like another database. No trace table was added. Set the trace path to a new file or to an existing trace file (code ${NOT_A_TRACE_FILE}).`;

function resultCode(error: unknown): string | number {
  // The Node adapter keeps the primary failure first if rollback fails too.
  const primary: unknown = error instanceof AggregateError ? error.errors[0] : error;
  const { errcode, code } = (primary ?? {}) as { errcode?: unknown; code?: unknown };
  // node:sqlite supplies the extended result in errcode; other drivers use code.
  const numeric = errcode ?? code;
  if (typeof numeric === 'number' && Number.isSafeInteger(numeric) && numeric >= 0) return numeric;
  // Allow driver result identifiers and the provider's own fixed schema refusal.
  // The refusal of a file that is not a trace is the provider's own too.
  if (typeof code === 'string' && /^(?:SQLITE_[A-Z0-9_]{1,64}|ERR_SQLITE_ERROR|sqlite_trace_unsupported_schema|sqlite_trace_not_a_trace_file)$/.test(code)) return code;
  return 'unavailable';
}

function resultKind(code: string | number): SqliteTraceFailureKind | undefined {
  // Extended SQLite codes keep the primary code in the low byte.
  if (typeof code === 'number') return numericKinds.get(code & 0xff);
  return symbolicKinds.get(code.split('_')[1] ?? '');
}

/** Result codes that say one row is wrong, not the file or the disk: value too big (18), constraint
 * (19), type mismatch (20) and a bind out of range (25). */
const RECORD_CODES: ReadonlySet<number> = new Set([18, 19, 20, 25]);

/** Whether a failed commit was one record's fault, so the rest of its batch can still be saved. */
export function refusesOneRecord(error: unknown): boolean {
  const primary: unknown = error instanceof AggregateError ? error.errors[0] : error;
  // A driver's own binding errors, and a record that cannot be turned into rows.
  if (primary instanceof TypeError || primary instanceof RangeError) return true;
  const code = resultCode(error);
  return typeof code === 'number' ? RECORD_CODES.has(code & 0xff) : /^SQLITE_(?:CONSTRAINT|MISMATCH|TOOBIG|RANGE)/.test(code);
}

export class SqliteTraceFailure extends Error implements SqliteTraceFailureFields {
  readonly code: `sqlite_trace_${Phase}_failed` | typeof NOT_A_TRACE_FILE;
  readonly kind: SqliteTraceFailureKind;
  readonly 'db.sqlite.error_code': string | number;

  constructor(phase: Phase, error: unknown, dropped = false) {
    const code = resultCode(error);
    const dropNote = dropped ? ` The ${phase === 'record' ? 'record' : 'batch'} was dropped.` : '';
    // This refusal keeps its own code and says what to do, whichever phase met it.
    if (code === NOT_A_TRACE_FILE) {
      super(NOT_A_TRACE_FILE_TEXT + dropNote);
      this.code = NOT_A_TRACE_FILE;
      this.kind = 'migration_failed';
      this['db.sqlite.error_code'] = code;
      return;
    }
    // The default opener can now detect an unsupported schema before the migration starts.
    const failurePhase = code === 'sqlite_trace_unsupported_schema' ? 'migration' : phase;
    // A recognized database condition is more informative than the migration phase alone.
    const kind = resultKind(code) ?? (failurePhase === 'migration' ? 'migration_failed' : 'unknown');
    super(`SQLite trace could not ${operations[failurePhase]}: ${descriptions[kind]} (code ${code}).${dropNote}`);
    this.code = `sqlite_trace_${failurePhase}_failed`;
    this.kind = kind;
    this['db.sqlite.error_code'] = code;
  }
}

function failureFields(error: SqliteTraceFailure): SqliteTraceFailureFields {
  return { kind: error.kind, 'db.sqlite.error_code': error['db.sqlite.error_code'] };
}

export function createFailureDiagnostics(
  onFailure?: (event: SqliteTraceDiagnostic) => void,
  observability?: SqliteTraceFailureObservability,
) {
  let lastFailure: SqliteTraceFailureFields | undefined;
  return {
    report({ error }: { error: unknown }) {
      const fields = error instanceof SqliteTraceFailure ? failureFields(error) : undefined;
      // Bookkeeping and admission errors are separate from SQLite writer failures.
      if (fields !== undefined) lastFailure = fields;
      // Diagnostics cannot fail the run.
      orFallbackSync({ work: () => onFailure?.({ error, ...fields }), fallback: undefined, step: 'sqlite-trace.onFailure' });
      // Incident export must use a host sink independent of the failing trace database.
      if (fields === undefined || observability === undefined) return;
      orFallbackSync({ work: () => {
        const operation = 'sqlite.trace.incident';
        const span = observability.trackOperation({ name: operation, attributes: { ...fields } });
        span.end({ outcome: 'failed', failed: true, attributes: { ...fields } });
        const trace = span.traceIds?.();
        const context = {
          operation, attributes: { ...fields },
          // Some host adapters cannot supply correlation IDs.
          ...(trace === undefined ? {} : { trace }),
        };
        void Promise.resolve(observability.reportError({ error, context })).catch(() => {});
      }, fallback: undefined, step: 'sqlite-trace.incident' });
    },
    shutdown() {
      // The last writer failure describes the shutdown even when the final drain itself succeeds.
      if (lastFailure === undefined || observability === undefined) return;
      const attributes = { ...lastFailure };
      orFallbackSync({ work: () => {
        observability.trackOperation({ name: 'sqlite.trace.shutdown', attributes }).end({ outcome: 'failed', failed: true, attributes });
      }, fallback: undefined, step: 'sqlite-trace.shutdown' });
    },
  };
}
