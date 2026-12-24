/**
 * @file Launch records: one row per process start, so a timing can be traced to the build and the
 * machine that produced it, and a start that never stopped cleanly can be found. A row never holds
 * a computer name, user name, serial number or path.
 *
 * The table and the `launch_id` columns are added when a launch is first recorded, not by the
 * versioned migrations: they are additive, so an older version of this package keeps opening the file.
 */
import { deleteBatches } from './delete-batches.js';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import type { ObservabilityProcessRole } from '@jini-ai/core/contracts/observability-module';
import type { SqliteTraceDatabase, SqliteTraceTags } from './contract.js';
import type { Statement } from './statements.js';

/** The tables whose rows say which launch wrote them. */
export const LAUNCH_TABLES = ['runs', 'turns', 'tool_calls', 'spans', 'errors', 'resource_samples'] as const;

export interface LaunchOptions {
  /** The host application's own version. */
  appVersion?: string | undefined;
  /** What this process is, e.g. `daemon`. A launch that ended unexpectedly is noticed under it. */
  role?: ObservabilityProcessRole | undefined;
  /** Reads the computer's model name. Replaceable so a test starts no system command. */
  readComputerModel?: (() => Promise<string | undefined>) | undefined;
  /** The folder Windows is installed in, from the host's own environment. @default 'C:\\Windows' */
  windowsRoot?: string | undefined;
}

const HEARTBEAT_MS = 60_000;
const MODEL_TIMEOUT_MS = 2_000;

const CREATE_LAUNCHES = `CREATE TABLE IF NOT EXISTS launches (
  launch_id TEXT PRIMARY KEY, app TEXT NOT NULL, scenario TEXT NOT NULL, "commit" TEXT NOT NULL,
  pid INTEGER NOT NULL, app_version TEXT, os TEXT NOT NULL, os_version TEXT NOT NULL, arch TEXT NOT NULL,
  cpu_model TEXT, computer_model TEXT, memory_bytes INTEGER NOT NULL, node_version TEXT NOT NULL,
  electron_version TEXT, started_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL, stopped_at INTEGER, active_connections INTEGER NOT NULL DEFAULT 0,
  role TEXT, end_noticed INTEGER
) STRICT`;

/** The same for every store in this process, so both ports of a host describe one launch. */
export function currentLaunchId(): string {
  return `${process.pid.toString(36)}-${Math.round(performance.timeOrigin).toString(36)}`;
}

/** A single line of bounded length, or null when nothing is left. */
export function label(value: string | undefined, max = 128): string | null {
  const text = value?.replace(/\p{Cc}+/gu, ' ').trim().slice(0, max);
  return text ? text : null;
}

/** The system version Electron reports, else the kernel release. Only the numbers are kept, because a
 * custom kernel's suffix is free text. */
function osVersion(): string {
  const system = (process as { getSystemVersion?: () => string }).getSystemVersion?.() ?? os.release();
  return /^\d+(?:\.\d+)*/.exec(system)?.[0] ?? '';
}

function cpuModel(): string | null {
  const model = label(os.cpus()[0]?.model);
  return model === 'unknown' ? null : model;
}

function launchRow({ tags, appVersion, role }: {
  tags: SqliteTraceTags; appVersion: string | undefined; role: string | undefined;
}) {
  const startedAt = Math.round(performance.timeOrigin);
  return {
    launch_id: currentLaunchId(), app: tags.app, scenario: tags.scenario, commit: tags.commit,
    pid: process.pid, app_version: label(appVersion, 64), role: label(role, 64),
    // 0: to be judged once if it never stops. A row from an older version has null and is left alone.
    end_noticed: 0,
    os: os.platform(), os_version: osVersion(), arch: process.arch,
    cpu_model: cpuModel(), memory_bytes: os.totalmem(),
    node_version: process.versions.node, electron_version: process.versions.electron ?? null,
    started_at: startedAt, last_seen_at: Date.now(),
  };
}

function commandOutput(file: string, args: readonly string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: MODEL_TIMEOUT_MS, windowsHide: true }, (error, stdout) => {
      if (error) reject(error);
      else resolve(String(stdout));
    });
  });
}

async function windowsModel(windowsRoot = 'C:\\Windows'): Promise<string | undefined> {
  const output = await commandOutput(`${windowsRoot}\\System32\\reg.exe`,
    ['query', 'HKLM\\HARDWARE\\DESCRIPTION\\System\\BIOS', '/v', 'SystemProductName']);
  return /SystemProductName\s+REG_SZ\s+(.+)/.exec(output)?.[1];
}

async function linuxModel(): Promise<string> {
  // Desktop firmware publishes the first file; boards with a device tree publish the second.
  try { return await readFile('/sys/devices/virtual/dmi/id/product_name', 'utf8'); }
  catch { return await readFile('/proc/device-tree/model', 'utf8'); }
}

const MODEL_READERS: Partial<Record<NodeJS.Platform, (windowsRoot?: string) => Promise<string | undefined>>> = {
  darwin: () => commandOutput('/usr/sbin/sysctl', ['-n', 'hw.model']),
  linux: linuxModel,
  win32: windowsModel,
};

/** The maker's model name, e.g. `MacBookPro18,3`. Undefined when it cannot be read cheaply; never throws. */
export async function readComputerModel({ windowsRoot }: Pick<LaunchOptions, 'windowsRoot'> = {}): Promise<string | undefined> {
  try {
    return label(await MODEL_READERS[os.platform()]?.(windowsRoot)) ?? undefined;
  } catch {
    return undefined;
  }
}

/** Columns added since the table first shipped. `end_noticed` has no default, so older rows stay null. */
const ADDED_COLUMNS = { active_connections: 'INTEGER NOT NULL DEFAULT 0', role: 'TEXT', end_noticed: 'INTEGER' };

async function ensureLaunchColumns(db: SqliteTraceDatabase) {
  const columns = await db.query({ sql: 'PRAGMA table_info(launches)' });
  for (const [name, type] of Object.entries(ADDED_COLUMNS)) {
    if (!columns.some(column => column.name === name)) {
      await db.exec({ sql: `ALTER TABLE launches ADD COLUMN ${name} ${type}` });
    }
  }
}

async function addLaunchSchema(db: SqliteTraceDatabase): Promise<void> {
  await db.transaction({ work: async () => {
    await db.exec({ sql: CREATE_LAUNCHES });
    await ensureLaunchColumns(db);
    for (const table of LAUNCH_TABLES) {
      const columns = await db.query({ sql: `PRAGMA table_info(${table})` });
      if (!columns.some(column => column.name === 'launch_id')) {
        await db.exec({ sql: `ALTER TABLE ${table} ADD COLUMN launch_id TEXT` });
      }
    }
  } });
}

/**
 * Stamps every row this connection inserts. Temporary triggers belong to the connection, so another
 * process writing the same file stamps its own rows, and a later update never moves a row.
 */
async function stampRows(db: SqliteTraceDatabase, launchId: string): Promise<void> {
  for (const table of LAUNCH_TABLES) {
    await db.exec({ sql: `CREATE TEMP TRIGGER IF NOT EXISTS jini_launch_${table} AFTER INSERT ON main.${table}
      BEGIN UPDATE ${table} SET launch_id = '${launchId}' WHERE rowid = NEW.rowid AND launch_id IS NULL; END` });
  }
}

/** A launch still beating within this long is taken to be running. */
export const RUNNING_WITHIN_MS = 3 * HEARTBEAT_MS;

/** Removes finished launches, keeping this process's own and any other that is still running. */
export async function clearLaunches(db: SqliteTraceDatabase, { before, now, keepGoing }: { before: number | undefined; now: number; keepGoing?: () => boolean }): Promise<void> {
  const older = before === undefined ? '' : ' AND coalesce(stopped_at, last_seen_at) < ?';
  await deleteBatches(db, {
    table: 'launches', where: `launch_id <> ? AND (stopped_at IS NOT NULL OR last_seen_at < ?)${older}`,
    params: [currentLaunchId(), now - RUNNING_WITHIN_MS, ...(before === undefined ? [] : [before])],
  }, keepGoing, true);
}

/** Drops launches last seen before `before`, keeping this process's own. */
export async function pruneLaunches(db: SqliteTraceDatabase, { before, keepGoing }: { before: number; keepGoing: () => boolean }): Promise<number> {
  if (!keepGoing()) return 0;
  const rows = await db.query({ sql: "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'launches'" });
  if (rows.length === 0) return 0;
  return deleteBatches(db, {
    table: 'launches', where: 'launch_id <> ? AND coalesce(stopped_at, last_seen_at) < ?',
    params: [currentLaunchId(), before],
  }, keepGoing);
}

type Write = (create: () => Statement, incident?: boolean) => unknown;

export function createLaunchRecorder({ tags }: { tags: SqliteTraceTags }, options: LaunchOptions = {}) {
  const row = launchRow({ tags, appVersion: options.appVersion, role: options.role });
  const id = row.launch_id;
  let timer: NodeJS.Timeout | undefined;
  let attached = false;
  let stopped = false;
  const set = (column: 'last_seen_at' | 'computer_model', value: number | string): Statement => (
    { sql: `UPDATE launches SET ${column} = ? WHERE launch_id = ?`, params: [value, id] });
  return {
    tags,
    /** Prepares a new connection: the schema, this launch's row and the row stamps. */
    async attach(db: SqliteTraceDatabase): Promise<void> {
      await addLaunchSchema(db);
      const columns = Object.keys(row) as (keyof typeof row)[];
      // A failed launch write must also roll back the connection's row stamps.
      await db.transaction({ work: async () => {
        await stampRows(db, id);
        await db.run({
          // Opening the file again in the same process continues the same launch.
          sql: `INSERT INTO launches (${columns.map(column => `"${column}"`).join(', ')}, active_connections)
            VALUES (${columns.map(() => '?').join(', ')}, 1)
            ON CONFLICT(launch_id) DO UPDATE SET stopped_at = NULL, last_seen_at = excluded.last_seen_at,
              app_version = coalesce(launches.app_version, excluded.app_version),
              active_connections = launches.active_connections + 1`,
          params: columns.map(column => row[column]),
        });
      } });
      attached = true;
    },
    /** Queues the first write, which opens the file without delaying the caller, then keeps the row fresh. */
    start(write: Write): void {
      const beat = () => { write(() => set('last_seen_at', Date.now())); };
      beat();
      timer = setInterval(beat, HEARTBEAT_MS);
      timer.unref();
      void (options.readComputerModel ?? (() => readComputerModel(options)))().then(model => {
        const name = label(model);
        if (!stopped && name !== null) write(() => set('computer_model', name));
      }).catch(() => {});
    },
    stop(write: Write): void {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      // Admitted from the incident reserve, so a full queue does not turn a clean stop into a lost one.
      // The AI and observability stores can close independently while sharing this launch.
      write(() => ({
        sql: `UPDATE launches SET active_connections = active_connections - 1,
          stopped_at = CASE WHEN active_connections = 1 THEN ? ELSE stopped_at END
          WHERE launch_id = ? AND active_connections > 0 AND ?`,
        params: [Date.now(), id, attached ? 1 : 0],
      }), true);
    },
  };
}

export type LaunchRecorder = ReturnType<typeof createLaunchRecorder>;
