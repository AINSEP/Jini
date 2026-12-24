import type { SqliteTraceDatabase } from './contract.js';

const CURRENT = '(SELECT generation FROM trace_clear_generation WHERE id = 1)';

/** Called in the same transaction that takes the rowid fences. A durable generation covers other
 * connections and overlapping clears without making existing trace tables rewrite their rows. */
export async function advanceClearGeneration(db: SqliteTraceDatabase): Promise<number | bigint> {
  await db.exec({ sql: `CREATE TABLE IF NOT EXISTS trace_clear_generation (
    id INTEGER PRIMARY KEY CHECK (id = 1), generation INTEGER NOT NULL) STRICT` });
  await db.run({ sql: `INSERT INTO trace_clear_generation (id, generation) VALUES (1, 1)
    ON CONFLICT(id) DO UPDATE SET generation = generation + 1` });
  const [row] = await db.query({ sql: 'SELECT generation FROM trace_clear_generation WHERE id = 1' });
  return row!.generation as number | bigint;
}

/** Only called with a known trace table name. The default covers all rows from older files. */
export async function installClearGeneration(db: SqliteTraceDatabase, table: string): Promise<void> {
  const columns = await db.query({ sql: `SELECT 1 FROM pragma_table_info('${table}') WHERE name = 'clear_generation'` });
  if (columns.length !== 0) return;
  await db.exec({ sql: `ALTER TABLE ${table} ADD COLUMN clear_generation INTEGER NOT NULL DEFAULT 0` });
  for (const action of ['INSERT', 'UPDATE'] as const) {
    // Changing the generation makes the guard false even with recursive triggers enabled.
    await db.exec({ sql: `CREATE TRIGGER ${table}_clear_${action.toLowerCase()} AFTER ${action} ON ${table}
      WHEN NEW.clear_generation <> ${CURRENT} BEGIN
        UPDATE ${table} SET clear_generation = ${CURRENT} WHERE rowid = NEW.rowid;
      END` });
  }
}
