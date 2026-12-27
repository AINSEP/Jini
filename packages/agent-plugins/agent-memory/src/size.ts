import type { MemorySettings } from './settings.js';
import type { MemorySqliteDb } from './sqlite.js';
import type { RemovedMemory } from './tidy.js';

type SizeRow = { key: number; bytes: number; rows: number; id: string; title: string; eligible: number };
type Limit = { table: string; rows: number; bytes: number };

function bytes(columns: readonly string[]): string {
  return columns.map(column => `COALESCE(length(CAST(${column} AS BLOB)), 0)`).join(' + ');
}

const TABLES = [
  {
    table: 'mem_records', grouped: `SELECT record_key, 1 AS rows, ${bytes([
      'id', 'type', 'title', 'body', 'kind', 'tags', 'aliases', 'when_to_use', 'steps', 'watch_for',
      'app_id', 'user_id', 'created_by', 'visibility', 'source', 'replaced_by', 'search_fields',
    ])} AS bytes FROM mem_records`,
  },
  {
    table: 'mem_field_values', grouped: `SELECT record_key, count(*) AS rows,
      sum(${bytes(['name', 'display_value'])} + CASE typeof(sort_value)
        WHEN 'integer' THEN 8 WHEN 'real' THEN 8 ELSE length(CAST(sort_value AS BLOB)) END) AS bytes
      FROM mem_field_values GROUP BY record_key`,
  },
  {
    table: 'mem_field_members', grouped: `SELECT record_key, count(*) AS rows,
      sum(${bytes(['name'])} + CASE typeof(value)
        WHEN 'integer' THEN 8 WHEN 'real' THEN 8 ELSE length(CAST(value AS BLOB)) END) AS bytes
      FROM mem_field_members GROUP BY record_key`,
  },
] as const;

function fits(rows: number, contentBytes: number, settings: MemorySettings): boolean {
  return rows <= settings.tableRows && contentBytes <= settings.tableBytes;
}

function enforceRecordTable(db: MemorySqliteDb, entry: typeof TABLES[number], settings: MemorySettings,
  removed: RemovedMemory[]): Limit | null {
  const records = db.prepare<[], SizeRow>(`
    WITH content AS (${entry.grouped})
    SELECT n.record_key AS key, n.id, n.title, content.bytes, content.rows,
      (n.source = 'inferred' AND n.pinned = 0) AS eligible
    FROM content JOIN mem_records n USING(record_key)
    ORDER BY n.times_used, coalesce(n.last_used_at, n.updated_at), n.record_key
  `).all();
  let rows = records.reduce((sum, row) => sum + row.rows, 0);
  let contentBytes = records.reduce((sum, row) => sum + row.bytes, 0);
  const remove = db.prepare<[number]>("DELETE FROM mem_records WHERE record_key = ? AND source = 'inferred' AND pinned = 0");
  for (const record of records) {
    if (fits(rows, contentBytes, settings)) break;
    if (!record.eligible || !remove.run(record.key).changes) continue;
    rows -= record.rows;
    contentBytes -= record.bytes;
    removed.push({ id: record.id, title: record.title, reason: 'table-cap' });
  }
  return fits(rows, contentBytes, settings) ? null : { table: entry.table, rows, bytes: contentBytes };
}

function enforceLessons(db: MemorySqliteDb, settings: MemorySettings, removed: RemovedMemory[]): void {
  const lessons = db.prepare<[], SizeRow>(`
    SELECT lesson_key AS key, tool_name AS id, problem AS title, 1 AS rows,
      ${bytes(['tool_name', 'problem', 'shape_hash', 'correct_call'])} AS bytes, 1 AS eligible
    FROM mem_tool_lessons ORDER BY times_helped, times_shown, last_seen_at, lesson_key
  `).all();
  let contentBytes = lessons.reduce((sum, row) => sum + row.bytes, 0);
  let rows = lessons.length;
  const remove = db.prepare<[number]>('DELETE FROM mem_tool_lessons WHERE lesson_key = ?');
  for (const lesson of lessons) {
    if (fits(rows, contentBytes, settings)) break;
    remove.run(lesson.key);
    contentBytes -= lesson.bytes;
    rows--;
    removed.push({ id: lesson.id, title: lesson.title, reason: 'table-cap' });
  }
}

const PROTECTED = [
  { table: 'mem_profiles', columns: ['user_id', 'facts'] },
  { table: 'mem_field_definitions', columns: ['name', 'type', 'item_type', 'unit'] },
  { table: 'mem_settings', columns: ['settings'] },
  { table: 'mem_migrations', columns: [] },
] as const;

/** Count content bytes in each table. Indexes and SQLite page allocation are host-owned. */
export function enforceMemoryCaps(db: MemorySqliteDb, settings: MemorySettings, removed: RemovedMemory[]): Limit[] {
  const unmet = TABLES.map(entry => enforceRecordTable(db, entry, settings, removed)).filter(item => item !== null);
  enforceLessons(db, settings, removed);
  for (const { table, columns } of PROTECTED) {
    const size = db.prepare<[], { rows: number; bytes: number }>(
      `SELECT count(*) AS rows, coalesce(sum(${bytes(columns) || '0'}), 0) AS bytes FROM ${table}`,
    ).get()!;
    if (!fits(size.rows, size.bytes, settings)) unmet.push({ table, ...size });
  }
  return unmet;
}
