import { DatabaseSync } from 'node:sqlite';

const maxRowsPerSweep = 128;
type IndexCursor = { db: DatabaseSync; version: number; after?: bigint };
type IndexRow = { key: bigint; path: string };

interface AliasIndexScan {
  step(): { kind: 'pending' } | { kind: 'changed' } | { kind: 'checked'; unused: string[] };
  close(): void;
}

function dataVersion(db: DatabaseSync): number {
  return db.prepare('PRAGMA data_version').get()!.data_version as number;
}

function openCursor(path: string): IndexCursor {
  const db = new DatabaseSync(path, { readOnly: true, timeout: 0 });
  try { return { db, version: dataVersion(db) }; }
  catch (error) { db.close(); throw error; }
}

function readRows({ db, after }: IndexCursor): IndexRow[] {
  // Rowid order without a filter or sort on rollout_path lets SQLite stop at the limit.
  const afterClause = after === undefined ? '' : ' WHERE rowid > ?';
  const statement = db.prepare(`SELECT rowid AS key, rollout_path AS path FROM threads${afterClause} ORDER BY rowid LIMIT ?`);
  statement.setReadBigInts(true);
  const args = after === undefined ? [maxRowsPerSweep] : [after, maxRowsPerSweep];
  return statement.all(...args) as IndexRow[];
}

function forgetReferenced({ unused, rows }: { unused: Set<string>; rows: readonly IndexRow[] }): void {
  for (const row of rows) {
    // Match a whole path segment, conservatively folding Windows separators and case.
    const path = row.path.replaceAll('\\', '/').toLowerCase();
    for (const name of unused) {
      if (path.includes(`/${name.toLowerCase()}/`)) unused.delete(name);
    }
  }
}

/** At most one rowid window per sweep. A writer anywhere invalidates earlier windows. */
export function openRolloutAliasIndex({ paths, names }: { paths: readonly string[]; names: readonly string[] }): AliasIndexScan {
  const cursors: IndexCursor[] = [];
  const close = () => { for (const cursor of cursors.splice(0)) cursor.db.close(); };
  try { for (const path of paths) cursors.push(openCursor(path)); }
  catch (error) { close(); throw error; }
  const unused = new Set(names);
  let index = 0;
  const unchanged = () => cursors.every(cursor => dataVersion(cursor.db) === cursor.version);
  return { close, step: () => {
    if (!unchanged()) return { kind: 'changed' };
    const cursor = cursors[index]!;
    const rows = readRows(cursor);
    forgetReferenced({ unused, rows });
    if (rows.length === maxRowsPerSweep) cursor.after = rows[rows.length - 1]!.key;
    else index++;
    if (unused.size > 0 && index < cursors.length) return { kind: 'pending' };
    return unchanged() ? { kind: 'checked', unused: [...unused] } : { kind: 'changed' };
  } };
}
