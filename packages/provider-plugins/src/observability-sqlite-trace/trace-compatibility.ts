import type { SqliteTraceDatabase } from './contract.js';

export const SCHEMA_VERSION = 5;
const TABLE = 'trace_compatibility';

export const COMPATIBILITY_EXISTS = `SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = '${TABLE}'`;
export const COMPATIBILITY_SQL = `SELECT minimum_reader, minimum_writer FROM ${TABLE} WHERE id = 1`;

class UnsupportedTraceSchemaError extends RangeError {
  readonly code = 'sqlite_trace_unsupported_schema' as const;
}

export type TraceAccess = 'reader' | 'writer';

function versionNumber(input: unknown): number {
  const version = Number(input);
  if (!Number.isSafeInteger(version) || version < 0) {
    throw new UnsupportedTraceSchemaError('Invalid SQLite trace schema compatibility number.');
  }
  return version;
}

/** A legacy file declares both minima implicitly with its schema number.
 * The file's schema version; a version this build does not know is refused, never guessed at.
 * A file with explicit minima can declare compatibility with an earlier reader or writer.
 */
export function validateCompatibility(versionInput: unknown, minimums: unknown, access: TraceAccess): number {
  const version = versionNumber(versionInput ?? 0);
  const row = minimums as { minimum_reader: unknown; minimum_writer: unknown } | undefined;
  const minimum = row === undefined ? version : versionNumber(row[`minimum_${access}`]);
  if (minimum > SCHEMA_VERSION) {
    throw new UnsupportedTraceSchemaError(`Unsupported SQLite trace schema version: ${version} (requires ${access} ${minimum})`);
  }
  return version;
}

/** Validate the stored version before changing the database file. */
export async function writableVersion(db: SqliteTraceDatabase): Promise<number> {
  const [row] = await db.query({ sql: 'PRAGMA user_version' });
  const [exists] = await db.query({ sql: COMPATIBILITY_EXISTS });
  const [minimums] = exists ? await db.query({ sql: COMPATIBILITY_SQL }) : [];
  return validateCompatibility(row?.user_version, minimums, 'writer');
}

/** Install the compatibility contract without changing user_version. The version conversion and
 * baseline minima commit together so a legacy version never inherits the wrong defaults. */
export async function ensureCompatibility(db: SqliteTraceDatabase): Promise<void> {
  await db.exec({ sql: `CREATE TABLE IF NOT EXISTS ${TABLE} (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    minimum_reader INTEGER NOT NULL CHECK (minimum_reader >= 0),
    minimum_writer INTEGER NOT NULL CHECK (minimum_writer >= minimum_reader)
  ) STRICT` });
  await db.run({
    sql: `INSERT OR IGNORE INTO ${TABLE} SELECT 1, user_version, user_version FROM pragma_user_version`,
  });
}
