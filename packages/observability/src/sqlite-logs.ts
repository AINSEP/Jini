import type { SqliteStatement } from '@jini-ai/core/contracts/storage';
import type { ServerLogEntry, ServerLogFilters } from '@jini-ai/core/contracts/site/platform-server-logs';
import { createLogBuffer, fitLogEntry, validateLogLimit, type LogBufferOptions } from './log-buffer.js';
import { readServerLogs, MAX_SERVER_LOG_LIMIT } from './server-logs/read-server-logs.js';

interface Connection {
  exec(sql: string): unknown;
  prepare(sql: string): Pick<SqliteStatement<(string | number)[]>, 'run' | 'all'>;
}

type Options = LogBufferOptions & { maxAgeMs?: number };
type Input = Omit<ServerLogEntry, 'at' | 'seq'>;

function atomic(db: Connection, write: () => void) {
  db.exec('SAVEPOINT jini_log_write');
  try {
    write();
    db.exec('RELEASE jini_log_write');
  } catch (error) {
    db.exec('ROLLBACK TO jini_log_write; RELEASE jini_log_write');
    throw error;
  }
}

function entryOf(value: unknown): ServerLogEntry {
  const { seq, line } = value as { seq: number; line: string };
  return { ...JSON.parse(line) as ServerLogEntry, seq: Number(seq) };
}

/** Bounded, masked server logs on a host-owned SQLite connection. The store is a ServerLogSourcePort.
 * Pass the first seq of a page as beforeSeq to read older matches, even with identical timestamps.
 * @example createSqliteLogStore({ db }).page({ level: 'warn', limit: 20 })
 */
export function createSqliteLogStore({ db }: { db: Connection }, options: Options = {}) {
  const { maxEntries = 2_000, maxBytes = 2_000_000, maxAgeMs = 7 * 86_400_000, now = () => new Date() } = options;
  validateLogLimit('maxEntries', maxEntries);
  validateLogLimit('maxAgeMs', maxAgeMs);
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
    append(input: Input) {
      const fitted = fitLogEntry(capture.append(input), maxBytes);
      if (!fitted) return;
      atomic(db, () => {
        insert.run(Date.parse(fitted.record.at), fitted.line, fitted.bytes);
        prune();
      });
    },
    page({ beforeSeq = Number.MAX_SAFE_INTEGER, ...filters }: ServerLogFilters & { beforeSeq?: number } = {}) {
      validateLogLimit('beforeSeq', beforeSeq);
      if (filters.limit !== undefined) validateLogLimit('limit', filters.limit);
      const limit = filters.limit === undefined ? {} : { limit: Math.min(filters.limit, MAX_SERVER_LOG_LIMIT) };
      return readServerLogs({ logs: { read: () => read(beforeSeq) } }, { ...filters, ...limit });
    },
    clear() { db.exec('DELETE FROM jini_server_logs'); },
  };
}
