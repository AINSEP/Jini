import { DatabaseSync } from 'node:sqlite';
import { setImmediate } from 'node:timers/promises';

const maxRowsPerSweep = 128;
type IndexCursor = { db: DatabaseSync; version: number; after?: bigint };
type IndexRow = { key: bigint; path: string };

interface AliasIndexScan {
  step(): { kind: 'pending' } | { kind: 'checked'; unused: string[] };
  recheck(required: { names: readonly string[] }): Promise<string[]>;
  isCurrent(): boolean;
  close(): void;
}

function dataVersion({ db }: Pick<IndexCursor, 'db'>): number {
  return db.prepare('PRAGMA data_version').get()!.data_version as number;
}

function openCursor({ path }: { path: string }): IndexCursor {
  const db = new DatabaseSync(path, { readOnly: true, timeout: 0 });
  try { return { db, version: dataVersion({ db }) }; }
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
    for (const segment of path.split('/').slice(1, -1)) unused.delete(segment);
  }
}

function advanceCursor({ cursor, unused }: { cursor: IndexCursor; unused: Set<string> }): boolean {
  const rows = readRows(cursor);
  forgetReferenced({ unused, rows });
  if (rows.length !== maxRowsPerSweep) return false;
  cursor.after = rows[rows.length - 1]!.key;
  return true;
}

function aliasSegments({ names }: { names: readonly string[] }): Set<string> {
  return new Set(names.map(name => name.toLowerCase()));
}

/** Recheck just before unlinking: a writer may have added a reference behind the cursor. */
async function recheckChanged({ cursors, names }: { cursors: readonly IndexCursor[]; names: readonly string[] }): Promise<string[]> {
  const unused = aliasSegments({ names });
  for (const cursor of cursors) {
    if (unused.size === 0) break;
    const version = dataVersion(cursor);
    if (version === cursor.version) continue;
    const fresh = { db: cursor.db, version };
    while (advanceCursor({ cursor: fresh, unused }) && unused.size > 0) await setImmediate();
    // If another write happened while yielding, isCurrent() will refuse the whole batch.
    cursor.version = version;
  }
  return names.filter(name => unused.has(name.toLowerCase()));
}

/** At most one rowid window per sweep. A writer anywhere invalidates earlier windows.
 * Use those windows only to find candidates, and recheck absence before unlinking.
 */
export function openRolloutAliasIndex({ paths, names }: { paths: readonly string[]; names: readonly string[] }): AliasIndexScan {
  const cursors: IndexCursor[] = [];
  const close = () => { for (const cursor of cursors.splice(0)) cursor.db.close(); };
  try { for (const path of paths) cursors.push(openCursor({ path })); }
  catch (error) { close(); throw error; }
  const unused = aliasSegments({ names });
  let index = 0;
  return {
    close,
    isCurrent: () => cursors.every(cursor => dataVersion(cursor) === cursor.version),
    recheck: ({ names }) => recheckChanged({ cursors, names }),
    step: () => {
      if (!advanceCursor({ cursor: cursors[index]!, unused })) index++;
      if (unused.size > 0 && index < cursors.length) return { kind: 'pending' };
      return { kind: 'checked', unused: names.filter(name => unused.has(name.toLowerCase())) };
    },
  };
}
