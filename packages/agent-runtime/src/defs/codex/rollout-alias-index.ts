import { DatabaseSync } from 'node:sqlite';

const maxRowsPerSweep = 128;
type IndexCursor = { db: DatabaseSync; after?: bigint };
type IndexRow = { key: bigint; path: string };

interface AliasIndexScan {
  step(): { kind: 'pending' } | { kind: 'checked'; unused: string[] };
  close(): void;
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

/** At most one rowid window per sweep. A writer anywhere invalidates earlier windows.
 * Use those windows only to find candidates, and recheck absence before unlinking.
 */
export function openRolloutAliasIndex({ paths, names }: { paths: readonly string[]; names: readonly string[] }): AliasIndexScan {
  const cursors: IndexCursor[] = [];
  const close = () => { for (const cursor of cursors.splice(0)) cursor.db.close(); };
  try { for (const path of paths) cursors.push({ db: new DatabaseSync(path, { readOnly: true, timeout: 0 }) }); }
  catch (error) { close(); throw error; }
  const unused = new Set(names);
  let index = 0;
  return { close, step: () => {
    const cursor = cursors[index]!;
    const rows = readRows(cursor);
    forgetReferenced({ unused, rows });
    if (rows.length === maxRowsPerSweep) cursor.after = rows[rows.length - 1]!.key;
    else index++;
    if (unused.size > 0 && index < cursors.length) return { kind: 'pending' };
    return { kind: 'checked', unused: [...unused] };
  } };
}

/** Recheck just before unlinking: a writer may have added a reference behind the cursor. */
export function rolloutAliasIsReferenced({ paths, name }: { paths: readonly string[]; name: string }): boolean {
  const segment = `/${name.toLowerCase()}/`;
  return paths.some(path => {
    const db = new DatabaseSync(path, { readOnly: true, timeout: 0 });
    try {
      // Match the same whole path segment after folding Windows separators and case.
      return db.prepare("SELECT 1 FROM threads WHERE instr(lower(replace(rollout_path, char(92), '/')), ?) > 0 LIMIT 1")
        .get(segment) !== undefined;
    } finally { db.close(); }
  });
}
