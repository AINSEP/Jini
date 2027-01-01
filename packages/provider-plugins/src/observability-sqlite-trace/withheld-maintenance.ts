import { setImmediate } from 'node:timers/promises';
import type { SqliteTraceDatabase, SqliteTraceRow, SqlValue } from './contract.js';
import { FACT_TEXT, TEXT_COLUMNS, blankEvidence } from './evidence-masking.js';
import { errorGroup } from './error-group.js';
import { SAME_TAGS } from './scope.js';
import { tableNames } from './signal-tables.js';
import { hasTraceLookup, noLinkedRows } from './stored-evidence.js';
import { SWEEP_COMPLETE, WITHHELD, WITHHELD_AGE, WITHHELD_MIN_AGE } from './withheld-schema.js';

const SLICE_ROWS = 64;
const MAX_SLICES = 8;
const tables = Object.keys(TEXT_COLUMNS);
const marks = (values: readonly unknown[]) => values.map(() => '?').join(', ');

function blankAssignments(fields: readonly string[]) {
  return fields.map(field => `${field} = CASE WHEN ${field} IS NULL THEN NULL ELSE ? END`).join(', ');
}

async function blankFacts(db: SqliteTraceDatabase, rows: readonly SqliteTraceRow[], tags: readonly SqlValue[]) {
  const group = errorGroup({ type: '', code: null, operation: '', locations: [] });
  const ids = rows.map(row => String(row.error_id));
  await db.run({
    sql: `UPDATE error_facts SET ${blankAssignments(FACT_TEXT)}, line = NULL, group_id = ?, grouped_by = ?
      WHERE ${SAME_TAGS} AND error_id IN (${marks(ids)})`,
    params: [...FACT_TEXT.map(blankEvidence), group.groupId, group.groupedBy, ...tags, ...ids],
  });
}

function sweepRows(db: SqliteTraceDatabase, table: string, marker: SqliteTraceRow, tags: readonly string[]) {
  const after = marker.sweep_rowid as SqlValue;
  const through = marker.pending_rule == null ? null : marker['through_' + table] as SqlValue;
  return db.query({
    sql: `SELECT rowid${table === 'errors' ? ', error_id' : ''} FROM ${table}
      WHERE ${SAME_TAGS} AND trace_id = ? ${after === null ? '' : 'AND rowid > ?'}
        ${through == null ? '' : 'AND rowid <= ?'} ORDER BY rowid LIMIT ?`,
    params: [...tags, String(marker.trace_id), ...(after === null ? [] : [after]), ...(through == null ? [] : [through]), SLICE_ROWS],
  });
}

async function blankWindow(db: SqliteTraceDatabase, table: string, marker: SqliteTraceRow, present: ReadonlySet<string>) {
  const tags = [String(marker.app), String(marker.scenario), String(marker.commit)];
  const rows = await sweepRows(db, table, marker, tags);
  if (rows.length === 0) return null;
  const fields = TEXT_COLUMNS[table]!;
  const ids = rows.map(row => row.rowid as SqlValue);
  const preserveRunLink = table === 'errors' ? "run_failure = CASE WHEN operation = 'run.failure' THEN 1 ELSE run_failure END, " : '';
  if (table === 'errors' && present.has('error_facts')) await blankFacts(db, rows, tags);
  await db.run({ sql: `UPDATE ${table} SET ${preserveRunLink}${blankAssignments(fields)} WHERE rowid IN (${marks(ids)})`,
    params: [...fields.map(blankEvidence), ...ids] });
  return ids.length === SLICE_ROWS ? ids.at(-1)! : null;
}

async function sweepSlice(db: SqliteTraceDatabase): Promise<boolean> {
  const [marker] = await db.query({
    sql: `SELECT rowid, * FROM ${WITHHELD} WHERE owner_token IS NULL AND sweep_table < ${SWEEP_COMPLETE}
      ORDER BY created_at, rowid LIMIT 1`,
  });
  if (!marker) return false;
  // Asked under the write lock: another process can create a table between two slices.
  const present = await tableNames(db);
  const position = Number(marker.sweep_table);
  const table = tables[position]!;
  if (present.has(table) && !await hasTraceLookup(db, table)) return false;
  const next = present.has(table) ? await blankWindow(db, table, marker, present) : null;
  // The cursor and the rows it covers commit together, including across two writers.
  await db.run({ sql: `UPDATE ${WITHHELD} SET sweep_table = ?, sweep_rowid = ? WHERE rowid = ?`,
    params: [position + Number(next === null), next, marker.rowid as SqlValue] });
  return true;
}

interface AgeCursor { readonly at: number; readonly id: SqlValue }

async function trimSlice(db: SqliteTraceDatabase, before: number, after: AgeCursor | undefined) {
  const start = after === undefined ? '' : 'AND (created_at, rowid) > (?, ?)';
  const cutoff = `min(?, ? - coalesce((SELECT value FROM trace_counters WHERE name = '${WITHHELD_AGE}'), ?))`;
  const rows = await db.query({
    sql: `SELECT created_at, rowid FROM ${WITHHELD} WHERE created_at < ${cutoff} ${start}
      ORDER BY created_at, rowid LIMIT ?`,
    params: [before, Date.now(), WITHHELD_MIN_AGE, ...(after ? [after.at, after.id] : []), SLICE_ROWS],
  });
  if (rows.length === 0) return undefined;
  const ids = rows.map(row => row.rowid as SqlValue);
  // The emptiness check and deletion share the write lock, so another writer cannot refill in between.
  await db.run({ sql: `DELETE FROM ${WITHHELD} AS marker WHERE rowid IN (${marks(ids)}) AND ${await noLinkedRows(db, 'marker')}`,
    params: ids });
  return ids.length === SLICE_ROWS ? { at: Number(rows.at(-1)!.created_at), id: ids.at(-1)! } : undefined;
}

async function hasMaintenanceWork(db: SqliteTraceDatabase, before: number): Promise<boolean> {
  const rows = await db.query({
    sql: `SELECT 1 FROM ${WITHHELD} WHERE owner_token IS NULL AND sweep_table < ${SWEEP_COMPLETE}
      UNION ALL SELECT 1 FROM ${WITHHELD} WHERE created_at < ? LIMIT 1`,
    params: [Math.min(before, Date.now() - WITHHELD_MIN_AGE)],
  });
  return rows.length !== 0;
}

export function createWithheldMaintenance() {
  let after: AgeCursor | undefined;
  return async (db: SqliteTraceDatabase, { before, keepGoing }: { before: number; keepGoing: () => boolean }) => {
    if (!(await tableNames(db)).has(WITHHELD) || !await hasMaintenanceWork(db, before)) return false;
    // Use fixed windows, including when every selected marker is still tied to evidence.
    after = await db.transaction({ work: () => trimSlice(db, before, after) });
    for (let i = 0; i < MAX_SLICES; i++) {
      if (!await db.transaction({ work: () => sweepSlice(db) })) return after !== undefined;
      if (!keepGoing()) break;
      await setImmediate();
    }
    return true;
  };
}
