/**
 * @file Removes completed trace rows, oldest first, in bounded batches. Candidates are read outside
 * the write transaction, so other processes sharing the file never wait while this one searches;
 * the transaction only rechecks the chosen rows by rowid and deletes them.
 */
import { setImmediate } from 'node:timers/promises';
import { serializeTraceAccess } from './contract.js';
import type { SqliteTraceDatabase, SqliteTraceRow, SqlValue } from './contract.js';
import { noteExpired, prepareExpiredTrim, trimExpired } from './expired-errors.js';
import { SAME_TAGS, scopeValues, type TraceScope } from './scope.js';
import { SIGNAL_TIMES, tableNames } from './signal-tables.js';

import { extraTraceTables, trimExtraTable, type ExtraTraceTable } from './trace-table-catalog.js';

const BATCH_SIZE = 100;
const MAX_BATCHES = 8;
/** The most rows one pass can remove. Only a file holding more rows than this skips the slow ramp. */
const PASS_ROWS = MAX_BATCHES * BATCH_SIZE;

function noOpenChild(table: string, condition = ''): string {
  return `NOT EXISTS (SELECT 1 FROM ${table} child WHERE child.app = runs.app
    AND child.scenario = runs.scenario AND child."commit" = runs."commit"
    AND child.trace_id = runs.trace_id AND child.ended_at IS NULL ${condition})`;
}

function openTools(hasAbandoned: boolean): string {
  // A terminal run and a result-less tool started before it ended identify legacy abandoned work,
  // including in an unmigrated file. The explicit flag remains valid through clock adjustments.
  if (!hasAbandoned) return noOpenChild('tool_calls', `AND NOT COALESCE(runs.outcome IN ('succeeded', 'failed', 'cancelled')
    AND child.started_at <= runs.ended_at AND child.is_error = 0 AND child.output_chars IS NULL, 0)`);
  const started = noOpenChild('tool_calls', 'AND child.abandoned = 0 AND child.started_at > runs.ended_at');
  const results = noOpenChild('tool_calls', 'AND child.abandoned = 0 AND (child.is_error <> 0 OR child.output_chars IS NOT NULL)');
  // Separate seeks keep abandoned children out of both terminal-run lookups.
  return `(CASE WHEN runs.outcome IN ('succeeded', 'failed', 'cancelled')
    THEN ${started} AND ${results} ELSE ${noOpenChild('tool_calls', 'AND child.abandoned = 0')} END)`;
}

const SOURCE_TIMES: Readonly<Record<string, string>> = {
  runs: 'ended_at', spans: 'ended_at', turns: 'ended_at', tool_calls: 'ended_at', errors: 'occurred_at', resource_samples: 'ts',
};

// An open run owns its children. An open stand-alone span owns its correlated incident.
const STANDALONE = `NOT EXISTS (SELECT 1 FROM runs owner WHERE owner.app = local.app AND owner.scenario = local.scenario
      AND owner."commit" = local."commit" AND owner.trace_id = local.trace_id)
    AND NOT EXISTS (SELECT 1 FROM spans active WHERE active.app = local.app AND active.scenario = local.scenario
      AND active."commit" = local."commit" AND active.trace_id = local.trace_id AND active.ended_at IS NULL)`;

// The newest incidents keep a bounded reserve even when the fixed overhead exceeds the budget.
const RESERVED_ERRORS = `(${STANDALONE}) AND local.rowid NOT IN (
  SELECT rowid FROM errors ORDER BY occurred_at DESC, rowid DESC LIMIT 32
)`;

interface Batch {
  db: SqliteTraceDatabase;
  /** The one tag tuple this pass may remove rows of; empty when it trims every tuple in the file. */
  scope: string[];
  cutoff: number;
  pressure: boolean;
  children: readonly string[];
  /** The signal tables the file holds. No run owns their rows, so removing a run leaves them. */
  signals: readonly string[];
  extra: readonly ExtraTraceTable[];
  closedChildren: string;
  includeStandalone: boolean;
  reserveErrors?: boolean;
  pressureBatchSize: number;
  /** The file has `trace_counters`; one pruned before any migration does not. */
  counted: boolean;
  scan: Scan;
}

interface Candidate {
  readonly source: string;
  readonly id: number | bigint;
  /** What orders rows that ended together: a run's trace id, otherwise the rowid. */
  readonly key: string | number | bigint;
  readonly at: number;
}

function source({ closedChildren, extra, reserveErrors }: Batch, table: string) {
  if (table === 'runs') {
    return { time: SOURCE_TIMES.runs, rowid: 'rowid', key: 'trace_id', from: 'runs', eligible: closedChildren };
  }
  const eligible = reserveErrors && table === 'errors' ? RESERVED_ERRORS : STANDALONE;
  const registered = extra.find(entry => entry.table === table);
  const signalTime = registered ? `"${registered.time}"` : SIGNAL_TIMES[table];
  return {
    time: signalTime ?? SOURCE_TIMES[table], rowid: 'local.rowid', key: 'local.rowid', from: `${table} local`,
    // A signal row stands alone: several of these tables name no trace.
    eligible: signalTime === undefined ? eligible : '1',
  };
}

/** Every table but `runs`, each removed from oldest first on its own. */
const detachedTables = ({ children, signals }: Pick<Batch, 'children' | 'signals'>) => [...children, ...signals];

function compareKeys(left: Candidate['key'], right: Candidate['key']): number {
  // SQLite orders numbers before text.
  const kind = Number(typeof left === 'string') - Number(typeof right === 'string');
  if (kind !== 0) return kind;
  return left < right ? -1 : Number(left > right);
}

function oldestFirst(left: Candidate, right: Candidate): number {
  return left.at - right.at || compareKeys(left.key, right.key) || compareKeys(left.source, right.source);
}

/** A tag filter, or one that matches every row when the pass is not bound to a tag tuple. */
const within = (scope: readonly string[], filter: string) => scope.length ? filter : '1';

interface Scan {
  readonly cursors: Map<string, Candidate>;
  readonly finished: Set<string>;
  more: boolean;
  frontier: number;
}

const RETENTION_SCAN = Symbol('trace retention scan');
type ScanOwner = SqliteTraceDatabase & { [RETENTION_SCAN]?: { scope: string; cursors: Map<string, Candidate> } };

function resumeScan(db: ScanOwner, scope: readonly string[]): Scan {
  const key = JSON.stringify(scope);
  const previous = db[RETENTION_SCAN];
  const cursors = previous?.scope === key ? previous.cursors : new Map<string, Candidate>();
  // Cursor state follows the connection and is released with it. It never enters the trace file.
  if (Object.isExtensible(db)) Object.defineProperty(db, RETENTION_SCAN, { value: { scope: key, cursors }, configurable: true });
  return { cursors, finished: new Set<string>(), more: false, frontier: Infinity };
}

function windowRanges({ time, rowid, key }: ReturnType<typeof source>, after: Candidate | undefined) {
  if (!after) return [{ sql: '1', params: [] }];
  const later = { sql: `${time} > ?`, params: [after.at] };
  // Separate the timestamp ties from the following timestamps so SQLite can seek into the
  // time index's rowid suffix even when a large set of rows has the exact same timestamp.
  return key === rowid ? [
    { sql: `${time} = ? AND ${rowid} > ?`, params: [after.at, after.id] }, later,
  ] : [
    { sql: `${time} = ? AND ${key} = ? AND ${rowid} > ?`, params: [after.at, after.key, after.id] },
    { sql: `${time} = ? AND ${key} > ?`, params: [after.at, after.key] }, later,
  ];
}

async function readWindow(input: Batch, table: string, newest: number): Promise<SqliteTraceRow[]> {
  const shape = source(input, table);
  const { time, rowid, key, from, eligible } = shape;
  const order = key === rowid ? `${time}, ${rowid}` : `${time}, ${key}, ${rowid}`;
  const rows: SqliteTraceRow[] = [];
  for (const range of windowRanges(shape, input.scan.cursors.get(table))) {
    const found = await input.db.query({
      sql: `WITH candidate_window AS MATERIALIZED (
        SELECT ${rowid} AS id, ${key} AS sort_key, ${time} AS at FROM ${from}
        WHERE ${within(input.scope, SAME_TAGS)} AND ${time} <= ? AND (${range.sql}) ORDER BY ${order} LIMIT ?
      )
      SELECT candidate_window.*, CASE WHEN ${eligible} THEN 1 ELSE 0 END AS eligible
        FROM candidate_window CROSS JOIN ${from} ON ${rowid} = candidate_window.id`,
      params: [...input.scope, newest, ...range.params, BATCH_SIZE - rows.length],
    });
    rows.push(...found);
    if (rows.length === BATCH_SIZE) break;
  }
  return rows;
}

function candidate(table: string, row: SqliteTraceRow): Candidate {
  return { source: table, id: row.id as number | bigint, key: row.sort_key as Candidate['key'], at: Number(row.at) };
}

/** The oldest eligible rows of one table, read in the order of its time index. */
// Only the rows in the current candidate window are checked for eligibility.
async function oldestOf(input: Batch, table: string, newest: number): Promise<Candidate[]> {
  const { scan } = input;
  if (scan.finished.has(table)) return [];
  const previous = scan.cursors.get(table);
  if (previous && previous.at > newest) return [];
  const rows = await readWindow(input, table, newest);
  const eligible = rows.filter(row => Number(row.eligible) === 1).map(row => candidate(table, row));
  if (rows.length === BATCH_SIZE) {
    scan.more = true;
    const latest = rows.reduce((at, row) => Math.max(at, Number(row.at)), -Infinity);
    scan.frontier = Math.min(scan.frontier, latest);
    // Eligible rows wait for deletion, including parents that still have children to remove.
    if (eligible.length === 0) {
      const ordered = rows.map(row => candidate(table, row))
        .sort((left, right) => oldestFirst(left, right) || compareKeys(left.id, right.id));
      scan.cursors.set(table, ordered.at(-1)!);
    }
  } else if (eligible.length === 0 && newest === scanEnd(input)) {
    scan.cursors.delete(table);
    scan.finished.add(table);
  }
  return eligible;
}

function scanEnd(input: Batch): number {
  return input.pressure ? Number.MAX_SAFE_INTEGER : input.cutoff - 1;
}

async function retentionCandidates(input: Batch): Promise<Candidate[]> {
  input.scan.more = false;
  input.scan.frontier = Infinity;
  let rows: Candidate[] = [];
  let newest = scanEnd(input);
  // The public maintenance API preserves detached rows by default. Provider retention opts in.
  for (const table of ['runs', ...(input.includeStandalone ? detachedTables(input) : [])]) {
    // Expired errors share the age limit. Under byte pressure, ordinary telemetry goes first.
    const ceiling = table === 'errors' ? Math.min(newest, input.cutoff - 1) : newest;
    rows = rows.concat(await oldestOf(input, table, ceiling)).sort(oldestFirst).slice(0, BATCH_SIZE);
    // A full batch bounds the next table's walk: nothing newer than its last row can be chosen, so
    // newer rows that a run owns are never visited.
    if (rows.length === BATCH_SIZE) newest = Math.min(newest, rows[BATCH_SIZE - 1]!.at);
  }
  return includeCurrentErrors(input, rows);
}

function includeCurrentErrors(input: Batch, rows: Candidate[]): Candidate[] | Promise<Candidate[]> {
  // A bounded scan may have more ordinary records farther along its cursor.
  if (!input.includeStandalone || !input.pressure || rows.length > 0 || input.scan.more) return rows;
  return oldestOf({ ...input, reserveErrors: input.extra.length > 0 }, 'errors', scanEnd(input));
}

// An expired batch never consumes younger rows until the host measures its effect.
async function planBatch(input: Batch) {
  const rows = await retentionCandidates(input);
  const expired = rows.filter(row => row.at < input.cutoff);
  // Take a fraction of the tail so an imprecise byte estimate does not clear all recent evidence.
  const limit = input.includeStandalone && rows.length < BATCH_SIZE
    ? Math.min(input.pressureBatchSize, Math.ceil(rows.length / 4)) : input.pressureBatchSize;
  // For pressure, every source must have looked at least this far before a newer row can go.
  // An empty ineligible window advances its cursor, so repeated passes can still reach that row.
  const selected = expired.length ? expired : rows.filter(row => row.at <= input.scan.frontier).slice(0, limit);
  return { selected, pressure: !expired.length };
}

class IncompleteTraceDeletionError extends Error {
  readonly code = 'sqlite_trace_incomplete_retention_delete' as const;
  constructor() { super('SQLite trace retention could not delete every selected trace row.'); }
}

const marks = (values: readonly unknown[]) => values.map(() => '?').join(',');
// Unary plus makes SQLite look the rows up by rowid instead of walking a tag-prefixed index.
const SAME_TAGS_BY_ROWID = '+app = ? AND +scenario = ? AND +"commit" = ?';

/**
 * Another process may have deleted a chosen row, reused its rowid, or reopened its work since it
 * was read. Only rows that are still eligible, inside the write transaction, are returned.
 */
async function stillEligible(input: Batch, table: string, selected: readonly Candidate[]): Promise<readonly SqliteTraceRow[]> {
  const chosen = selected.filter(row => row.source === table);
  if (!chosen.length) return [];
  const { time, rowid, key, from, eligible } = source(input, table);
  return input.db.query({
    sql: `SELECT ${rowid} AS id, ${key} AS sort_key, app, scenario, "commit" FROM ${from}
      WHERE ${rowid} IN (${marks(chosen)}) AND ${within(input.scope, SAME_TAGS_BY_ROWID)} AND +${time} <= ? AND ${eligible}`,
    params: [...chosen.map(row => row.id), ...input.scope, Math.max(...chosen.map(row => row.at))],
  });
}

/** Remembers the errors about to be removed, inside the transaction that removes them. */
async function noteRemoved({ db, counted }: Batch, table: string, where: string, params: readonly SqlValue[]): Promise<void> {
  if (counted && table === 'errors') await noteExpired(db, { where, params });
}

/** Facts go with their error. Without it, nothing links them to a trace whose text must be hidden. */
async function deleteFacts({ db }: Batch, table: string, where: string, params: readonly SqlValue[]): Promise<number> {
  if (table !== 'errors' || !(await tableNames(db)).has('error_facts')) return 0;
  const key = 'app, scenario, "commit", error_id';
  return db.run({ sql: `DELETE FROM error_facts WHERE (${key}) IN (SELECT ${key} FROM errors WHERE ${where})`, params: [...params] });
}

async function deleteRows(input: Batch, table: string, rows: readonly SqliteTraceRow[]): Promise<number> {
  const { db, scope } = input;
  const ids = rows.map(row => row.id as number | bigint);
  const where = `rowid IN (${marks(ids)}) AND ${within(scope, SAME_TAGS_BY_ROWID)}`;
  await noteRemoved(input, table, where, [...ids, ...scope]);
  const facts = await deleteFacts(input, table, where, [...ids, ...scope]);
  const removed = await db.run({ sql: `DELETE FROM ${table} WHERE ${where}`, params: [...ids, ...scope] });
  if (removed !== ids.length) throw new IncompleteTraceDeletionError();
  return removed + facts;
}

async function deleteRuns(input: Batch, selected: readonly Candidate[]) {
  const rows = await stillEligible(input, 'runs', selected);
  if (!rows.length) return { removed: 0, childrenRemoved: 0, pending: false };
  const { pending, childrenRemoved } = await deleteOwned(input, rows);
  const complete = rows.filter(row => !pending.has(ownerKey(row)));
  const removed = complete.length === 0 ? 0 : await deleteRows(input, 'runs', complete);
  return { removed, childrenRemoved, pending: pending.size > 0 };
}

const ownerTags = (row: SqliteTraceRow): string[] => [row.app, row.scenario, row.commit] as string[];
const ownerKey = (row: SqliteTraceRow): string => JSON.stringify(ownerTags(row));

async function deleteOwnedBatch(input: Batch, table: string, { tags, traces }: { tags: string[]; traces: string[] }, limit: number) {
  // Under size pressure, keep recent errors even when their run is selected.
  const separate = table === 'errors' && input.includeStandalone && input.pressure;
  const age = separate ? 'AND occurred_at < ?' : '';
  const rows = await input.db.query({
    sql: `SELECT rowid AS id FROM ${table} WHERE ${SAME_TAGS} AND trace_id IN (${marks(traces)}) ${age} LIMIT ?`,
    params: [...tags, ...traces, ...(separate ? [input.cutoff] : []), limit + 1],
  });
  const deletion = rows.slice(0, limit);
  if (deletion.length > 0) await deleteRows(input, table, deletion);
  return { removed: deletion.length, pending: rows.length > limit };
}

/** A run owns only the rows that share its tag tuple, even when two tuples use one trace id. */
async function deleteOwned(input: Batch, runs: readonly SqliteTraceRow[]) {
  const owners = new Map<string, { tags: string[]; traces: string[] }>();
  for (const run of runs) {
    const id = ownerKey(run);
    const owner = owners.get(id) ?? { tags: ownerTags(run), traces: [] };
    owner.traces.push(run.sort_key as string);
    owners.set(id, owner);
  }
  const pending = new Set<string>();
  let remaining = BATCH_SIZE;
  for (const [id, owner] of owners) {
    for (const table of input.children) {
      // Keep the owning run until every child table has finished, so a later slice can resume.
      const result = await deleteOwnedBatch(input, table, owner, remaining);
      remaining -= result.removed;
      if (result.pending) pending.add(id);
    }
  }
  return { pending, childrenRemoved: BATCH_SIZE - remaining };
}

async function deleteSelected(input: Batch, selected: readonly Candidate[], expiredIndex: boolean) {
  const runs = await deleteRuns(input, selected);
  let removed = runs.removed;
  for (const table of detachedTables(input)) {
    const rows = await stillEligible(input, table, selected);
    if (rows.length) removed += await deleteRows(input, table, rows);
  }
  const markersPending = input.counted && await trimExpired(input.db, BATCH_SIZE, expiredIndex);
  return { removed, childrenRemoved: runs.childrenRemoved, pending: runs.pending || markersPending };
}

/** Rowid spans, not counts: two index probes per table instead of a scan. */
async function approximateRows(db: SqliteTraceDatabase, tables: readonly string[]): Promise<number> {
  let total = 0;
  for (const table of tables) {
    const [row] = await db.query({ sql: `SELECT COALESCE((SELECT max(rowid) FROM ${table})
      - (SELECT min(rowid) FROM ${table}) + 1, 0) AS approximate_rows` });
    total += Number(row?.approximate_rows);
  }
  return total;
}

/**
 * The first pressure batch, sized from how far over budget the file is. A file a single pass could
 * clear keeps the one-row ramp. A larger one starts at an eighth of its estimated excess, and the
 * batch cap leaves its newest rows untouched however wrong the estimate is.
 */
async function firstPressureBatch(db: SqliteTraceDatabase, detached: readonly string[], bytes: number, maxBytes: number) {
  if (bytes <= maxBytes) return 1;
  const rows = await approximateRows(db, ['runs', ...detached]);
  if (rows <= PASS_ROWS) return 1;
  const excess = rows * (bytes - maxBytes) / bytes;
  return Math.min(BATCH_SIZE, Math.max(1, Math.floor(excess / MAX_BATCHES)));
}

function checkedNumber(value: number, minimum: number) {
  if (!Number.isSafeInteger(value) || value < minimum) throw new RangeError('Invalid trace retention value');
  return value;
}

async function hasColumn(db: SqliteTraceDatabase, table: string, column: string): Promise<boolean> {
  return (await db.query({ sql: `SELECT 1 FROM pragma_table_info('${table}') WHERE name = '${column}'` })).length > 0;
}

async function prunedTables(db: SqliteTraceDatabase) {
  const children = ['turns', 'tool_calls', 'spans', 'errors'];
  // A v1 trace can be pruned directly, before any writer has migrated it.
  if (await hasColumn(db, 'resource_samples', 'ts')) children.push('resource_samples');
  // Without these under the size limit, trace rows would be removed to make room for them.
  const present = await tableNames(db);
  // Group facts stay with their error even if a different table is over its budget.
  const extra = await extraTraceTables(db, present);
  const signals = [...Object.keys(SIGNAL_TIMES).filter(name => name !== 'error_facts' && present.has(name)),
    ...extra.map(entry => entry.table)];
  const hasAbandoned = await hasColumn(db, 'tool_calls', 'abandoned');
  const closedChildren = [noOpenChild('turns'), openTools(hasAbandoned), noOpenChild('spans')].join(' AND ');
  return { children, signals, extra, closedChildren, counted: await hasColumn(db, 'trace_counters', 'name') };
}

interface Pass extends Omit<Batch, 'pressure' | 'pressureBatchSize'> {
  maxBytes: number;
  bytes: number;
  usedBytes: () => Promise<number>;
  keepGoing: () => boolean;
}

function passIsDone({ bytes, target, pressure, selected }: { bytes: number; target: number; pressure: boolean; selected: number }) {
  return bytes <= target && (pressure || selected < BATCH_SIZE);
}

/** Standalone records are pruned in batches sized to the excess; a run's own prune keeps the full one. */
async function startingBatch(pass: Pass): Promise<number> {
  return pass.includeStandalone
    ? firstPressureBatch(pass.db, detachedTables(pass), pass.bytes, pass.maxBytes) : BATCH_SIZE;
}

/** What the batches of one pass carry forward. */
interface Progress { bytes: number; removed: number; removedRoots: number; target: number; pressureBatchSize: number }

function tighten({ maxBytes }: Pass, progress: Progress): void {
  progress.target = maxBytes - Math.ceil(maxBytes / 5);
  // Escalate bounded batches when many small rows contribute to excess storage.
  progress.pressureBatchSize = Math.min(progress.pressureBatchSize * 2, BATCH_SIZE);
}

/** Plans and deletes one batch. True once nothing is left for this pass to do. */
async function pruneBatch(pass: Pass, progress: Progress): Promise<boolean> {
  const batch = { ...pass, pressure: progress.bytes > progress.target, pressureBatchSize: progress.pressureBatchSize };
  const { selected, pressure } = await planBatch(batch);
  if (!selected.length && !batch.counted) return !batch.scan.more;
  const expiredIndex = batch.counted && await prepareExpiredTrim(pass.db, BATCH_SIZE);
  const deleted = await pass.db.transaction({ work: () => deleteSelected({ ...batch, pressure, reserveErrors: pressure && batch.extra.length > 0 }, selected, expiredIndex) });
  if (selected.length === 0) return !deleted.pending && !batch.scan.more;
  const removed = deleted.removed + deleted.childrenRemoved;
  progress.removed += removed;
  progress.removedRoots += deleted.removed;
  progress.bytes = checkedNumber(await pass.usedBytes(), 0);
  if (pressure && removed > 0) tighten(pass, progress);
  return !deleted.pending && !batch.scan.more && passIsDone({ bytes: progress.bytes, target: progress.target, pressure, selected: selected.length });
}

/** True when work may remain: the host said stop, or the batch limit was reached. */
async function pruneBatches(pass: Pass, progress: Progress): Promise<boolean> {
  for (let count = 0; count < MAX_BATCHES; count++) {
    if (await pruneBatch(pass, progress)) return false;
    if (!pass.keepGoing()) break;
    await setImmediate();
  }
  return true;
}

async function prunePass(pass: Pass) {
  const { maxBytes, bytes } = pass;
  const progress: Progress = { bytes, removed: 0, removedRoots: 0, target: maxBytes, pressureBatchSize: await startingBatch(pass) };
  const pending = await pruneBatches(pass, progress);
  return { removed: progress.removed, removedRoots: progress.removedRoots, overBudget: progress.bytes > maxBytes, pending };
}

async function trimCatalog(db: SqliteTraceDatabase, tables: readonly ExtraTraceTable[], maxBytes: number,
  keepGoing: () => boolean): Promise<number> {
  let removed = 0;
  for (const entry of tables) {
    removed += await trimExtraTable(db, entry, maxBytes);
    // Continue on the next scheduled pass instead of holding the writer across many deletions.
    if (removed > 0 && !keepGoing()) break;
  }
  return removed;
}

type PruneOptions = TraceScope & {
  nowMs: number; maxAgeMs: number; maxBytes: number; usedBytes: () => Promise<number>; includeStandalone?: boolean;
  keepGoing?: () => boolean;
};

/**
 * For a caller that already holds the connection through `serializeTraceAccess`. `everyTag` trims
 * the oldest rows of the whole file: the byte budget is the file's, so trimming only one tuple
 * would delete its newest rows while older commits kept filling the file.
 */
export async function pruneHeld(options: PruneOptions & { everyTag?: boolean }): Promise<{ removed: number; removedRoots: number; overBudget: boolean; pending: boolean }> {
  const { db, tags, nowMs, maxAgeMs, maxBytes, usedBytes, includeStandalone = false, keepGoing = () => true } = options;
  const scope = options.everyTag ? [] : scopeValues(tags);
  const cutoff = checkedNumber(nowMs, 0) - checkedNumber(maxAgeMs, 1);
  checkedNumber(maxBytes, 1);
  // Measured before any query, so a bad measurement fails before the file is read.
  const bytes = checkedNumber(await usedBytes(), 0);
  const sources = await prunedTables(db);
  const removed = options.everyTag ? await trimCatalog(db, sources.extra, maxBytes, keepGoing) : 0;
  // Finish bounded work on over-budget extension tables before using built-in rows for that space.
  if (removed > 0) return { removed, removedRoots: removed, overBudget: (await usedBytes()) > maxBytes, pending: true };
  return prunePass({ db, scope, cutoff, maxBytes, bytes, usedBytes, includeStandalone, keepGoing, scan: resumeScan(db, scope), ...sources });
}

/**
 * Maintain a dedicated, authorized trace database. The host measures the storage it uses.
 * `keepGoing` is asked after each batch, so a host can bound how long one pass holds its thread.
 */
export function pruneCompletedTraces(options: PruneOptions): Promise<{ removed: number; overBudget: boolean }> {
  return serializeTraceAccess(options.db, async () => {
    const { removedRoots, overBudget } = await pruneHeld(options);
    return { removed: removedRoots, overBudget };
  });
}
