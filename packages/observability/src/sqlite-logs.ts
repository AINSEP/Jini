import type { SqliteStatement } from '@jini-ai/core/contracts/storage';
import { settleTracker } from '@jini-ai/core/errors/idioms';
import { createConsoleLogger } from '@jini-ai/core/primitives';
import type { ServerLogEntry, ServerLogFilters } from '@jini-ai/core/contracts/site/platform-server-logs';
import { createLogBuffer, fitLogEntry, validateLogLimit, type LogBufferOptions } from './log-buffer.js';
import { readServerLogs, MAX_SERVER_LOG_LIMIT } from './server-logs/read-server-logs.js';

interface Connection {
  exec(sql: string): unknown;
  prepare(sql: string): Pick<SqliteStatement<(string | number)[]>, 'run' | 'all'>;
}

/** One lost record. `lost` counts them since the store was opened. */
export interface LogWriteFailure { readonly error: unknown; readonly lost: number }
type Options = LogBufferOptions & {
  maxAgeMs?: number;
  /** Hears of every record that could not be stored. Without it the console gets one fixed warning per outage. */
  onWriteFailure?: (failure: LogWriteFailure) => void;
};
type Input = Omit<ServerLogEntry, 'at' | 'seq'>;

function atomic(db: Connection, write: () => void) {
  db.exec('SAVEPOINT jini_log_write');
  try {
    write();
    db.exec('RELEASE jini_log_write');
  } catch (error) {
    // SQLite may have rolled back by itself, which removes the savepoint. The first error is the cause.
    settleTracker({ end: () => db.exec('ROLLBACK TO jini_log_write; RELEASE jini_log_write') });
    throw error;
  }
}

/** Counts lost records and tells the host. Neither may fail the work that was only logging. */
function createLossReport(onWriteFailure: Options['onWriteFailure']) {
  let lost = 0;
  let warned = false;
  // The console can feed this same store, so the flag is set before the warning is written.
  const warnOnce = () => {
    if (warned) return;
    warned = true;
    createConsoleLogger({ prefix: '' }).warn({ message: '[server-logs] a log record could not be stored; application work continues' });
  };
  return {
    lostCount: () => lost,
    stored(): void { warned = false; },
    failed(error: unknown): void {
      lost += 1;
      settleTracker({ end: () => (onWriteFailure ? onWriteFailure({ error, lost }) : warnOnce()) });
    },
  };
}

function entryOf(value: unknown): ServerLogEntry {
  const { seq, line } = value as { seq: number; line: string };
  return { ...JSON.parse(line) as ServerLogEntry, seq: Number(seq) };
}

/** Bounded, masked server logs on a host-owned SQLite connection. The store is a ServerLogSourcePort.
 * A record that cannot be stored is counted and reported, and `append` returns false; it never throws.
 * Pass the first seq of a page as beforeSeq to read older matches, even with identical timestamps.
 * @example createSqliteLogStore({ db }).page({ level: 'warn', limit: 20 })
 */
export function createSqliteLogStore({ db }: { db: Connection }, options: Options = {}) {
  const { maxEntries = 2_000, maxBytes = 2_000_000, maxAgeMs = 7 * 86_400_000, now = () => new Date(), onWriteFailure } = options;
  validateLogLimit('maxEntries', maxEntries);
  validateLogLimit('maxAgeMs', maxAgeMs);
  const loss = createLossReport(onWriteFailure);
  const capture = createLogBuffer({ ...options, maxEntries: 1 });
  db.exec(`CREATE TABLE IF NOT EXISTS jini_server_logs (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, line TEXT NOT NULL, bytes INTEGER NOT NULL
  ) STRICT`);
  const insert = db.prepare('INSERT INTO jini_server_logs(at, line, bytes) VALUES (?, ?, ?)');
  const expire = db.prepare('DELETE FROM jini_server_logs WHERE at < ?');
  const trim = db.prepare(`DELETE FROM jini_server_logs WHERE seq <= (
    SELECT max(seq) FROM (SELECT seq, row_number() OVER newest AS position, sum(bytes) OVER newest AS size
      FROM jini_server_logs WINDOW newest AS (ORDER BY seq DESC)) WHERE position > ? OR size > ?)`);
  const select = db.prepare('SELECT seq, line FROM jini_server_logs WHERE seq < ? ORDER BY seq');
  const prune = () => {
    expire.run(now().getTime() - maxAgeMs);
    trim.run(maxEntries, maxBytes);
  };
  atomic(db, prune);

  function read(beforeSeq = Number.MAX_SAFE_INTEGER) {
    expire.run(now().getTime() - maxAgeMs);
    return { capturing: true, entries: select.all(beforeSeq).map(entryOf) };
  }

  return {
    read,
    /** Returns whether the record was stored. */
    append(input: Input): boolean {
      try {
        const fitted = fitLogEntry(capture.append(input), maxBytes);
        if (!fitted) return false;
        atomic(db, () => {
          insert.run(Date.parse(fitted.record.at), fitted.line, fitted.bytes);
          prune();
        });
      } catch (error) {
        loss.failed(error);
        return false;
      }
      loss.stored();
      return true;
    },
    lostCount: loss.lostCount,
    page({ beforeSeq = Number.MAX_SAFE_INTEGER, ...filters }: ServerLogFilters & { beforeSeq?: number } = {}) {
      validateLogLimit('beforeSeq', beforeSeq);
      if (filters.limit !== undefined) validateLogLimit('limit', filters.limit);
      const limit = filters.limit === undefined ? {} : { limit: Math.min(filters.limit, MAX_SERVER_LOG_LIMIT) };
      return readServerLogs({ logs: { read: () => read(beforeSeq) } }, { ...filters, ...limit });
    },
    clear() { db.exec('DELETE FROM jini_server_logs'); },
  };
}
