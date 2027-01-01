/**
 * @file Removes completed trace rows in bounded batches, favoring incidents and failed jobs under
 * size pressure. Candidates are read outside
 * the write transaction, so other processes sharing the file never wait while this one searches;
 * the transaction only rechecks the chosen rows by rowid and deletes them.
 */
import { checkedTableLimits, retentionSteps } from './table-retention.js';
import type { TraceRetention } from './retention-policy.js';
import { currentLaunchId } from './launch.js';
import { setImmediate } from 'node:timers/promises';
import { serializeTraceAccess } from './contract.js';
import type { SqliteTraceDatabase, SqliteTraceRow, SqlValue } from './contract.js';
import { noteExpired, prepareExpiredTrim, trimExpired } from './expired-errors.js';
import { SAME_TAGS, scopeValues, type TraceScope } from './scope.js';
import { SIGNAL_TIMES, tableNames } from './signal-tables.js';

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

interface Batch {
  policy?: { now: number; limits: NonNullable<TraceRetention['tableLimits']> };
  db: SqliteTraceDatabase;
  /** The one tag tuple this pass may remove rows of; empty when it trims every tuple in the file. */
  scope: string[];
  cutoff: number;
  strictOldestFirst: boolean;
  pressure: boolean;
  children: readonly string[];
  /** The signal tables the file holds. No run owns their rows, so removing a run leaves them. */
  signals: readonly string[];
  closedChildren: string;
  includeStandalone: boolean;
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
  readonly reserved?: true;
}

function source({ closedChildren, cutoff }: Batch, table: string) {
  if (table === 'runs') {
    return { time: SOURCE_TIMES.runs, rowid: 'rowid', key: 'trace_id', from: 'runs', eligible: closedChildren };
  }
  if (table === 'launches') {
    return { time: 'coalesce(stopped_at, last_seen_at)', rowid: 'local.rowid', key: 'local.rowid', from: 'launches local',
      eligible: `local.launch_id <> '${currentLaunchId()}' AND (stopped_at IS NOT NULL OR last_seen_at < ${cutoff})` };
  }
  const signalTime = table === 'crashes' ? 'occurred_at' : SIGNAL_TIMES[table];
  return {
    time: signalTime ?? SOURCE_TIMES[table], rowid: 'local.rowid', key: 'local.rowid', from: `${table} local`,
    // A signal row stands alone: several of these tables name no trace.
    eligible: signalTime === undefined ? STANDALONE : '1',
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

/** Failed jobs share the reserve that protects recent incidents. Apply the age limit to both tiers. */
function jobEligibility(input: Batch, table: string, reserved: boolean): { sql: string; params: SqlValue[] } {
  if (input.strictOldestFirst || table !== 'job_runs' || !input.pressure) return { sql: '1', params: [] };
  return reserved
    ? { sql: "local.state = 'failed'", params: [] }
    : { sql: "(local.at < ? OR local.state <> 'failed')", params: [input.cutoff] };
}

const scanKey = (table: string, reserved: boolean) => reserved ? table + ':reserved' : table;

async function readWindow(input: Batch, table: string, newest: number, reserved: boolean): Promise<SqliteTraceRow[]> {
  const shape = source(input, table);
  const { time, rowid, key, from, eligible } = shape;
  const priority = jobEligibility(input, table, reserved);
  const order = key === rowid ? `${time}, ${rowid}` : `${time}, ${key}, ${rowid}`;
  const rows: SqliteTraceRow[] = [];
  for (const range of windowRanges(shape, input.scan.cursors.get(scanKey(table, reserved)))) {
    const found = await input.db.query({
      sql: `WITH candidate_window AS MATERIALIZED (
        SELECT ${rowid} AS id, ${key} AS sort_key, ${time} AS at FROM ${from}
        WHERE ${within(input.scope, SAME_TAGS)} AND ${time} <= ? AND (${range.sql}) ORDER BY ${order} LIMIT ?
      )
      SELECT candidate_window.*, CASE WHEN ${eligible} AND ${priority.sql} THEN 1 ELSE 0 END AS eligible
        FROM candidate_window CROSS JOIN ${from} ON ${rowid} = candidate_window.id`,
      params: [...input.scope, newest, ...range.params, BATCH_SIZE - rows.length, ...priority.params],
    });
    rows.push(...found);
    if (rows.length === BATCH_SIZE) break;
  }
  return rows;
}

function candidate(table: string, row: SqliteTraceRow, reserved: boolean): Candidate {
  return { source: table, id: row.id as number | bigint, key: row.sort_key as Candidate['key'],
    at: Number(row.at), ...(reserved ? { reserved: true } : {}) };
}

/** The oldest eligible rows of one table, read in the order of its time index. */
// Only the rows in the current candidate window are checked for eligibility.
async function oldestOf(input: Batch, table: string, newest: number, reserved = false): Promise<Candidate[]> {
  const { scan } = input;
  const key = scanKey(table, reserved);
  if (scan.finished.has(key)) return [];
  const previous = scan.cursors.get(key);
  if (previous && previous.at > newest) return [];
  const rows = await readWindow(input, table, newest, reserved);
  const eligible = rows.filter(row => Number(row.eligible) === 1).map(row => candidate(table, row, reserved));
  if (rows.length === BATCH_SIZE) {
    scan.more = true;
    const latest = rows.reduce((at, row) => Math.max(at, Number(row.at)), -Infinity);
    scan.frontier = Math.min(scan.frontier, latest);
    // Eligible rows wait for deletion, including parents that still have children to remove.
    if (eligible.length === 0) {
      const ordered = rows.map(row => candidate(table, row, reserved))
        .sort((left, right) => oldestFirst(left, right) || compareKeys(left.id, right.id));
      scan.cursors.set(key, ordered.at(-1)!);
    }
  } else if (eligible.length === 0 && newest === scanEnd(input)) {
    scan.cursors.delete(key);
    scan.finished.add(key);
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
    const ceiling = !input.strictOldestFirst && table === 'errors' ? Math.min(newest, input.cutoff - 1) : newest;
    rows = rows.concat(await oldestOf(input, table, ceiling)).sort(oldestFirst).slice(0, BATCH_SIZE);
    // A full batch bounds the next table's walk: nothing newer than its last row can be chosen, so
    // newer rows that a run owns are never visited.
    if (rows.length === BATCH_SIZE) newest = Math.min(newest, rows[BATCH_SIZE - 1]!.at);
  }
  return input.strictOldestFirst ? rows : includeReserved(input, rows);
}

async function includeReserved(input: Batch, rows: Candidate[]): Promise<Candidate[]> {
  // A bounded scan may have more ordinary records farther along its cursor.
  if (!input.includeStandalone || !input.pressure || rows.length > 0 || input.scan.more) return rows;
  const tables = input.signals.includes('job_runs') ? ['errors', 'job_runs'] : ['errors'];
  const reserved = await Promise.all(tables.map(table => oldestOf(input, table, scanEnd(input), true)));
  return reserved.flat().sort(oldestFirst).slice(0, BATCH_SIZE);
}

async function tableBatch(input: Batch, policy: NonNullable<Batch['policy']>) {
  const tables = ['runs', ...(input.includeStandalone ? detachedTables(input) : [])];
  input.scan.more = false;
  for await (const step of retentionSteps({ ...policy, db: input.db, tables, cutoff: input.cutoff, pressure: input.pressure })) {
    const batch = { ...input, cutoff: step.cutoff, pressure: step.pressure };
    // An empty expiry scan says nothing about rows eligible under size pressure.
    batch.scan.finished.clear();
    const rows = await oldestOf(batch, step.table, scanEnd(batch), step.reserved);
    if (rows.length || batch.scan.more) {
      const selected = step.pressure ? rows.slice(0, input.pressureBatchSize) : rows;
      return { selected, pressure: step.pressure, cutoff: step.cutoff };
    }
  }
  return { selected: [], pressure: false, cutoff: input.cutoff };
}

// An expired batch never consumes younger rows until the host measures its effect.
async function planBatch(input: Batch) {
  if (input.policy) return tableBatch(input, input.policy);
  const rows = await retentionCandidates(input);
  const expired = rows.filter(row => row.at < input.cutoff);
  // Take a fraction of the tail so an imprecise byte estimate does not clear all recent evidence.
  const limit = input.includeStandalone && rows.length < BATCH_SIZE
    ? Math.min(input.pressureBatchSize, Math.ceil(rows.length / 4)) : input.pressureBatchSize;
  // For pressure, every source must have looked at least this far before a newer row can go.
  // An empty ineligible window advances its cursor, so repeated passes can still reach that row.
  const selected = expired.length ? expired : rows.filter(row => row.at <= input.scan.frontier).slice(0, limit);
  return { selected, pressure: !expired.length, cutoff: input.cutoff };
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
  const priority = jobEligibility(input, table, chosen[0]?.reserved === true);
  return input.db.query({
    sql: `SELECT ${rowid} AS id, ${key} AS sort_key, app, scenario, "commit" FROM ${from}
      WHERE ${rowid} IN (${marks(chosen)}) AND ${within(input.scope, SAME_TAGS_BY_ROWID)} AND +${time} <= ? AND ${eligible} AND ${priority.sql}`,
    params: [...chosen.map(row => row.id), ...input.scope, Math.max(...chosen.map(row => row.at)), ...priority.params],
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
  const separate = !input.strictOldestFirst && table === 'errors' && input.includeStandalone && input.pressure;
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

async function prunedTables(db: SqliteTraceDatabase, ordered: boolean) {
  const children = ['turns', 'tool_calls', 'spans', 'errors'];
  // A v1 trace can be pruned directly, before any writer has migrated it.
  if (await hasColumn(db, 'resource_samples', 'ts')) children.push('resource_samples');
  // Without these under the size limit, trace rows would be removed to make room for them.
  const present = await tableNames(db);
  // Group facts stay with their error even if a different table is over its budget.
  const signals = Object.keys(SIGNAL_TIMES).filter(name => name !== 'error_facts' && present.has(name));
  if (ordered) signals.push(...['launches', 'crashes'].filter(name => present.has(name)));
  const hasAbandoned = await hasColumn(db, 'tool_calls', 'abandoned');
  const closedChildren = [noOpenChild('turns'), openTools(hasAbandoned), noOpenChild('spans')].join(' AND ');
  return { children, signals, closedChildren, counted: await hasColumn(db, 'trace_counters', 'name') };
}

interface Pass extends Omit<Batch, 'pressure' | 'pressureBatchSize'> {
  maxBytes: number;
  bytes: number;
  usedBytes: () => Promise<number>;
  keepGoing: () => boolean;
}

function passIsDone({ bytes, target, pressure, selected, pending }: { pending: boolean; bytes: number; target: number; pressure: boolean; selected: number }) {
  return !pending && bytes <= target && (pressure || selected < BATCH_SIZE);
}

/** Standalone records are pruned in batches sized to the excess; a run's own prune keeps the full one. */
async function startingBatch(pass: Pass): Promise<number> {
  return pass.includeStandalone
    ? firstPressureBatch(pass.db, detachedTables(pass), pass.bytes, pass.maxBytes) : BATCH_SIZE;
}

/** What the batches of one pass carry forward. */
interface Progress { bytes: number; removed: number; removedRoots: number; target: number; pressureBatchSize: number }

function tightenIfNeeded({ maxBytes }: Pass, progress: Progress, pressure: boolean): void {
  if (!pressure) return;
  progress.target = maxBytes - Math.ceil(maxBytes / 5);
  // Escalate bounded batches when many small rows contribute to excess storage.
  progress.pressureBatchSize = Math.min(progress.pressureBatchSize * 2, BATCH_SIZE);
}

/** Plans and deletes one batch. True once nothing is left for this pass to do. */
async function pruneBatch(pass: Pass, progress: Progress): Promise<boolean> {
  const batch = { ...pass, pressure: progress.bytes > progress.target, pressureBatchSize: progress.pressureBatchSize };
  const { selected, pressure, cutoff } = await planBatch(batch);
  if (selected.length === 0 && !batch.counted) return !batch.scan.more;
  const expiredIndex = batch.counted && await prepareExpiredTrim(pass.db, BATCH_SIZE);
  const deleted = await pass.db.transaction({ work: () => deleteSelected({ ...batch, pressure, cutoff }, selected, expiredIndex) });
  if (selected.length === 0) return !deleted.pending && !batch.scan.more;
  const removed = deleted.removed + deleted.childrenRemoved;
  progress.removed += removed;
  progress.removedRoots += deleted.removed;
  progress.bytes = checkedNumber(await pass.usedBytes(), 0);
  if (pressure && removed > 0) tightenIfNeeded(pass, progress, batch.pressure);
  if (pass.policy) return false;
  return passIsDone({ bytes: progress.bytes, target: progress.target, pressure, selected: selected.length,
    pending: deleted.pending || batch.scan.more });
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

type PruneOptions = TraceScope & Pick<TraceRetention, 'tableLimits'> & {
  nowMs: number; maxAgeMs: number; maxBytes: number; usedBytes: () => Promise<number>; includeStandalone?: boolean;
  strictOldestFirst?: boolean;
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
  const strictOldestFirst = options.strictOldestFirst === true;
  const scan = resumeScan(db, [String(strictOldestFirst), ...scope]);
  const limits = checkedTableLimits(options.tableLimits);
  const policy = limits ? { policy: { now: nowMs, limits } } : {};
  return prunePass({ ...policy, db, scope, cutoff, maxBytes, bytes, usedBytes, includeStandalone, keepGoing, strictOldestFirst, scan, ...await prunedTables(db, limits !== undefined) });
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
