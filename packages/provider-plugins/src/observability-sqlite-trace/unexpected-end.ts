/**
 * @file The "ended unexpectedly" notice. An earlier launch that recorded no clean stop and whose process
 * is gone becomes one crash, unless it already has one for its own process role: a killed process or a
 * native crash never reaches a handler, so this is all that says it happened.
 */
import type { SqliteTraceDatabase, SqliteTraceRow, SqliteTraceTags } from './contract.js';
import { announce, hasLaunchCrash, writeCrashes, type CrashImported } from './crash-import.js';
import type { CrashRecord } from './crash-record.js';
import { launchStatus, probeProcess } from './launch-status.js';
import { currentLaunchId } from './launch.js';

const UNJUDGED = `SELECT * FROM launches
  WHERE app = ? AND scenario = ? AND launch_id <> ? AND stopped_at IS NULL AND end_noticed = 0`;

const textOf = (value: unknown): string | null => (value === null || value === undefined ? null : String(value));

/** Dated at the launch's last beat, the last moment it is known to have been running. */
function endedCrash(row: SqliteTraceRow): CrashRecord {
  return {
    version: 1,
    tags: { app: String(row.app), scenario: String(row.scenario), commit: String(row.commit) },
    crashId: `ended-unexpectedly-${String(row.launch_id)}`,
    at: Number(row.last_seen_at),
    role: textOf(row.role) ?? 'unknown',
    launchId: String(row.launch_id),
    appVersion: textOf(row.app_version),
    reason: 'ended_unexpectedly',
    exitCode: null, lastOperation: null, traceId: null, errorType: null, errorCode: null,
    locations: [], stack: null, message: null,
  };
}

async function endedLaunches(db: SqliteTraceDatabase, { app, scenario }: SqliteTraceTags): Promise<SqliteTraceRow[]> {
  const rows = await db.query({ sql: UNJUDGED, params: [app, scenario, currentLaunchId()] });
  const ended: SqliteTraceRow[] = [];
  for (const row of rows) {
    const status = await launchStatus(
      { launchId: String(row.launch_id), pid: Number(row.pid), lastSeenAt: Number(row.last_seen_at), stoppedAt: null },
      { now: Date.now(), probe: probeProcess },
    );
    if (status === 'ended_unexpectedly') ended.push(row);
  }
  return ended;
}

/** Runs inside the caller's transaction. */
async function noticeLaunches(db: SqliteTraceDatabase, rows: readonly SqliteTraceRow[]): Promise<CrashRecord[]> {
  const records: CrashRecord[] = [];
  for (const row of rows) {
    const launchId = String(row.launch_id);
    // Marked even when it has its own crash: judged once, so a cleared notice does not come back, and
    // two processes opening at once tell only one of them.
    const marked = await db.run({
      sql: 'UPDATE launches SET end_noticed = 1 WHERE launch_id = ? AND end_noticed = 0 AND stopped_at IS NULL',
      params: [launchId],
    });
    if (marked > 0 && !await hasLaunchCrash(db, { launchId, role: textOf(row.role) })) records.push(endedCrash(row));
  }
  return records.length === 0 ? [] : writeCrashes(db, records);
}

export async function noticeUnexpectedEnds({ db, tags, report, imported }: {
  db: SqliteTraceDatabase; tags: SqliteTraceTags; report: (input: { error: unknown }) => void;
  imported?: CrashImported | undefined;
}): Promise<void> {
  // Judged before the write lock: looking a process up can take seconds.
  const ended = await endedLaunches(db, tags);
  if (ended.length === 0) return;
  let added: CrashRecord[] = [];
  await db.transaction({ work: async () => { added = await noticeLaunches(db, ended); } });
  if (imported !== undefined) announce(added, imported, report);
}
