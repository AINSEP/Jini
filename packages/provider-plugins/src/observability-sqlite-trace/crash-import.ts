/**
 * @file Brings waiting crashes into the trace. The `crashes` table is added when the first one is
 * imported, not by the versioned migrations, so an older version of this package keeps opening the file.
 */
import { deleteBatches } from './delete-batches.js';
import type { ImportedCrash } from '@jini-ai/core/contracts/observability-module';
import type { SqliteTraceDatabase } from './contract.js';
import { hasCrashFiles, readWaitingCrashes, removeCrashFile, type WaitingCrash } from './crash-files.js';
import type { CrashRecord } from './crash-record.js';
import { errorFactStatements, errorGroup } from './error-facts.js';
import { ERROR_KEY, upsert, type Statement } from './statements.js';
import { combineRules, createEvidenceMasking, traceOf, writeEvidence } from './withheld-evidence.js';
import { maskColumn, type EvidenceRule } from './evidence-masking.js';
import { rewriteError } from './stored-evidence.js';

export const CREATE_CRASHES = `CREATE TABLE IF NOT EXISTS crashes (
  app TEXT NOT NULL, scenario TEXT NOT NULL, "commit" TEXT NOT NULL, crash_id TEXT NOT NULL,
  occurred_at INTEGER NOT NULL, role TEXT NOT NULL, launch_id TEXT, app_version TEXT, reason TEXT,
  exit_code INTEGER, last_operation TEXT, trace_id TEXT, error_type TEXT, error_code TEXT,
  locations TEXT NOT NULL DEFAULT '[]', PRIMARY KEY (app, scenario, "commit", crash_id)
) STRICT`;

const ERROR_ROW = 'app = ? AND scenario = ? AND "commit" = ? AND error_id = ?';

function crashStatement(record: CrashRecord): Statement {
  const row = {
    ...record.tags, crash_id: record.crashId, occurred_at: record.at, role: record.role,
    launch_id: record.launchId, app_version: record.appVersion, reason: record.reason, exit_code: record.exitCode,
    last_operation: record.lastOperation, trace_id: record.traceId, error_type: record.errorType,
    error_code: record.errorCode, locations: JSON.stringify(record.locations),
  };
  // With no column left to update, a crash already stored is left as it is.
  return upsert({ table: 'crashes', conflictOn: Object.keys(row), row });
}

/** A crash whose message is not kept is described by its type and code, or by its reason. */
export function crashSummary({ errorType, errorCode, reason }: Pick<CrashRecord, 'errorType' | 'errorCode' | 'reason'>): string {
  if (errorType === null) return reason === null ? 'process_crash' : `process_crash: ${reason}`;
  return errorCode === null ? errorType : `${errorType} [${errorCode}]`;
}

/** A killed process takes with it what it had not yet written, and nothing can count that. */
function errorMessage(record: CrashRecord): string {
  if (record.message !== null) return record.message;
  if (record.reason !== 'ended_unexpectedly') return crashSummary(record);
  return `${crashSummary(record)}. Records it had not yet written when it ended are lost and are not counted.`;
}

/** A row already there keeps its text, unless it is only a placeholder. */
function errorStatement(record: CrashRecord, stamped: boolean): Statement {
  return upsert({ table: 'errors', conflictOn: ERROR_KEY,
    updateWhere: 'errors.synthetic = 1 AND excluded.synthetic = 0', row: {
    synthetic: 0, ...record.tags, error_id: record.crashId, operation: 'process.crash', label: record.role,
    level: 'fatal', code: record.errorCode, trace_id: record.traceId,
    message: errorMessage(record), stack: record.stack, occurred_at: record.at,
    launch_id: stamped ? record.launchId ?? undefined : undefined,
  } });
}

type CrashRule = (traceId: string | null | undefined) => Promise<EvidenceRule>;

async function addError(db: SqliteTraceDatabase, record: CrashRecord, stamped: boolean, ruleFor: CrashRule): Promise<void> {
  const key = [record.tags.app, record.tags.scenario, record.tags.commit, record.crashId];
  const [queued] = await db.query({ sql: `SELECT rowid, * FROM errors WHERE ${ERROR_ROW}`, params: key });
  const source = traceOf(queued);
  const rule = combineRules(await ruleFor(record.traceId), source === record.traceId ? undefined : await ruleFor(source));
  if (queued?.synthetic === 1 && source !== record.traceId && rule !== undefined) await rewriteError(db, queued, rule);
  await writeEvidence(db, [errorStatement(record, stamped)], rule);
  // The row stamps would otherwise give an unknown launch the one doing the importing.
  if (queued === undefined && stamped && record.launchId === null) {
    await db.run({ sql: `UPDATE errors SET launch_id = NULL WHERE ${ERROR_ROW}`, params: key });
  }
  await writeEvidence(db, errorFactStatements({
    errorId: record.crashId, origin: null, synthetic: false, occurredAt: record.at, tags: record.tags,
    launchId: record.launchId,
    facts: { type: record.errorType, code: record.errorCode, operation: 'process.crash', locations: record.locations },
  }), rule);
}

async function isStored(db: SqliteTraceDatabase, { tags, crashId }: CrashRecord): Promise<boolean> {
  const rows = await db.query({
    sql: 'SELECT 1 FROM crashes WHERE app = ? AND scenario = ? AND "commit" = ? AND crash_id = ?',
    params: [tags.app, tags.scenario, tags.commit, crashId],
  });
  return rows.length > 0;
}

/** Whether a launch already has a crash, of one process role or, with `null`, of any.
 * An exit observed in an Electron child is excluded from that any-role lookup.
 */
export async function hasLaunchCrash(
  db: SqliteTraceDatabase, { launchId, role }: { launchId: string; role: string | null },
): Promise<boolean> {
  const table = await db.query({ sql: "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'crashes'" });
  if (table.length === 0) return false;
  const rows = await db.query(role === null
    // Older launches may lack a role. Exits observed by their Electron parent still belong to children.
    ? { sql: "SELECT 1 FROM crashes WHERE launch_id = ? AND role NOT IN ('electron-renderer', 'electron-helper')", params: [launchId] }
    : { sql: "SELECT 1 FROM crashes WHERE launch_id = ? AND (role = ? OR role = '')", params: [launchId, role] });
  return rows.length > 0;
}

function safeNotification(record: CrashRecord, rule: EvidenceRule): CrashRecord {
  if (rule === undefined) return record;
  const text = (value: string | null) => value === null ? null : maskColumn('message', value, rule);
  return {
    ...record, role: text(record.role) ?? '', appVersion: text(record.appVersion), reason: text(record.reason),
    lastOperation: text(record.lastOperation), errorType: text(record.errorType), errorCode: text(record.errorCode),
    stack: text(record.stack), message: text(record.message),
    locations: rule === null ? [] : record.locations.map(location => ({
      ...location, file: text(location.file) ?? '', functionName: text(location.functionName),
    })),
  };
}

/** Runs inside the caller's transaction. Returns the crashes that were not stored before. */
export async function writeCrashes(db: SqliteTraceDatabase, records: readonly CrashRecord[], sharedRule?: CrashRule): Promise<CrashRecord[]> {
  await db.exec({ sql: CREATE_CRASHES });
  await db.exec({ sql: 'CREATE INDEX IF NOT EXISTS crashes_by_occurred_at ON crashes (occurred_at)' });
  await db.exec({ sql: 'CREATE INDEX IF NOT EXISTS crashes_by_trace ON crashes (app, scenario, "commit", trace_id)' });
  const columns = await db.query({ sql: 'PRAGMA table_info(errors)' });
  const stamped = columns.some(column => column.name === 'launch_id');
  const added: CrashRecord[] = [];
  for (const record of records) {
    const cache = new Map();
    const evidence = sharedRule === undefined ? createEvidenceMasking(record.tags) : undefined;
    const ruleFor: CrashRule = sharedRule ?? (id => evidence!.rule(db, cache, id));
    const rule = await ruleFor(record.traceId);
    if (!await isStored(db, record)) added.push(safeNotification(record, rule));
    await writeEvidence(db, [crashStatement(record)], rule);
    await addError(db, record, stamped, ruleFor);
  }
  return added;
}

/** All in one transaction. The caller holds the connection. Importing a crash again changes nothing. */
export async function storeCrashes(db: SqliteTraceDatabase, records: readonly CrashRecord[]): Promise<void> {
  await db.transaction({ work: async () => { await writeCrashes(db, records); } });
}

/** Told once for each crash imported, with the text its record kept. */
export type CrashImported = (crash: ImportedCrash) => void;

export function announce(records: readonly CrashRecord[], imported: CrashImported, report: (input: { error: unknown }) => void): void {
  for (const { at, role, appVersion, errorType, errorCode, traceId, message, stack, locations } of records) {
    try {
      const { groupId } = errorGroup({ type: errorType, code: errorCode, operation: 'process.crash', locations });
      // A record saved without its message was saved by an app that keeps no error text.
      imported({
        at, role, appVersion, errorType, errorCode, traceId, message, stack: message === null ? null : stack, groupId,
      });
    } catch (error) {
      report({ error });
    }
  }
}

/** Each file is removed only after its rows are committed. */
export async function importCrashes({ db, directory, report, imported, damaged }: {
  db: SqliteTraceDatabase; directory: string; report: (input: { error: unknown }) => void;
  imported?: CrashImported | undefined;
  damaged?: ((input: { error: unknown }) => void) | undefined;
}): Promise<void> {
  // Nothing waiting takes no write lock.
  if (!hasCrashFiles(directory)) return;
  let waiting: WaitingCrash[] = [];
  let added: CrashRecord[] = [];
  // Read under the write lock: a crash that a clear has since removed must not be brought back.
  await db.transaction({ work: async () => {
    waiting = readWaitingCrashes(directory, report, damaged);
    if (waiting.length > 0) added = await writeCrashes(db, waiting.map(crash => crash.record));
  } });
  for (const { file } of waiting) removeCrashFile(file, report);
  if (imported !== undefined) announce(added, imported, report);
}

/** Removes crash rows, all or those from before a time, and returns how many. */
export async function removeCrashRows(db: SqliteTraceDatabase, before: number | undefined, keepGoing?: () => boolean): Promise<number> {
  if (keepGoing?.() === false) return 0;
  const table = await db.query({ sql: "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'crashes'" });
  if (table.length === 0) return 0;
  return deleteBatches(db, before === undefined
    ? { table: 'crashes' }
    : { table: 'crashes', where: 'occurred_at < ?', params: [before] }, keepGoing);
}
