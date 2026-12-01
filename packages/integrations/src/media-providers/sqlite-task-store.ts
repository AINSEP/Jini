/** Durable media tasks with transactional create/update and host-injected SQLite. */
import type { SqliteSyncOpener } from '@jini-ai/core/contracts/storage';
import { loadMediaSqliteOpener } from './sqlite-driver.adapter.js';
import type {
  MediaTask,
  MediaTaskCreateInput,
  MediaTaskError,
  MediaTaskListOptions,
  MediaTaskPatch,
  MediaTaskStatus,
  MediaTaskStore,
} from './task-store.js';

import { applyTaskPatch, buildNewTask } from './task-lifecycle.js';

interface TaskRow {
  id: string;
  owner_ref: string;
  status: string;
  surface: string | null;
  model: string | null;
  progress: string;
  file: string | null;
  error: string | null;
  started_at: number;
  ended_at: number | null;
  created_at: number;
  updated_at: number;
}

/**
 * Reconstructs a `MediaTask` from a stored row. `surface`/`model` are
 * conditionally spread: the store never assigns `undefined` to an optional field (this package's
 * `exactOptionalPropertyTypes: true` tsconfig would reject that) — a task
 * created without a `surface`/`model` has no key at all, not a key set to
 * `undefined`.
 */
function rowToTask(row: TaskRow): MediaTask {
  return {
    id: row.id,
    ownerRef: row.owner_ref,
    status: row.status as MediaTaskStatus,
    progress: JSON.parse(row.progress) as readonly string[],
    file: row.file === null ? null : (JSON.parse(row.file) as unknown),
    error: row.error === null ? null : (JSON.parse(row.error) as MediaTaskError),
    startedAt: row.started_at,
    endedAt: row.ended_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.surface !== null ? { surface: row.surface } : {}),
    ...(row.model !== null ? { model: row.model } : {}),
  };
}

/** A `MediaTaskStore` backed by a `better-sqlite3` database, plus a `close()` to release the file handle. */
export interface SqliteMediaTaskStore extends MediaTaskStore {
  close(): Promise<void>;
}

/**
 * Opens (creating if absent) a `better-sqlite3` database at `dbPath` and
 * returns a `MediaTaskStore` backed by it. Pass `':memory:'` for a
 * non-durable in-process database (useful in tests that want SQL semantics
 * without a file). Schema creation is idempotent (`CREATE TABLE IF NOT
 * EXISTS`), so re-opening the same file resumes from whatever was durably
 * committed — this is what makes an in-flight job's state survive a
 * process restart: reopening the same path sees the committed tasks.
 *
 * `better-sqlite3` (a native compiled addon) is dynamically imported by the default
 * adapter only when no host opener is supplied
 * rather than statically at module scope (mirroring `@jini-ai/daemon`'s
 * `loadRealSpawnPty`/`node-pty` pattern) — this package's root barrel
 * re-exports this module unconditionally, so a static top-level import would
 * force every consumer of `@jini-ai/integrations/media-providers`, even one wanting only
 * `renderStub`, to load the native binary at module-evaluation time. Now
 * only an actual `createSqliteMediaTaskStore` call pays that cost, and it
 * fails cleanly (a rejected promise) rather than crashing unrelated imports
 * if the platform/environment lacks a usable prebuild.
 */
export async function createSqliteMediaTaskStore(
  { dbPath, open: suppliedOpen }: { dbPath: string; open?: SqliteSyncOpener },
  _options: Record<string, never> = {},
): Promise<SqliteMediaTaskStore> {
  const open = suppliedOpen ?? await loadMediaSqliteOpener({});
  const db = open(dbPath, {});
  db.pragma('journal_mode = WAL');

  initializeMediaTaskSchema(db);
  const statements = prepareMediaTaskStatements(db);
  const writeRow = createMediaTaskRowWriter(statements);
  const transactions = createMediaTaskWriteTransactions(db, statements, writeRow);
  return createMediaTaskMethods({ db, statements, transactions });
}

function initializeMediaTaskSchema(db: ReturnType<SqliteSyncOpener>) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS jini_media_tasks (
      id TEXT PRIMARY KEY,
      owner_ref TEXT NOT NULL,
      status TEXT NOT NULL,
      surface TEXT,
      model TEXT,
      progress TEXT NOT NULL,
      file TEXT,
      error TEXT,
      started_at INTEGER NOT NULL,
      ended_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_jini_media_tasks_owner
      ON jini_media_tasks (owner_ref, status);
  `);
}

function prepareMediaTaskStatements(db: ReturnType<SqliteSyncOpener>) {
  const getStmt = db.prepare<[string], TaskRow>('SELECT * FROM jini_media_tasks WHERE id = ?');
  const insertStmt = db.prepare<
    [string, string, string, string | null, string | null, string, string | null, string | null, number, number | null, number, number]
  >(`
    INSERT INTO jini_media_tasks
      (id, owner_ref, status, surface, model, progress, file, error, started_at, ended_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const updateStmt = db.prepare<
    [string, string | null, string | null, string, string | null, string | null, number | null, number, string]
  >(`
    UPDATE jini_media_tasks
    SET status = ?, surface = ?, model = ?, progress = ?, file = ?, error = ?, ended_at = ?, updated_at = ?
    WHERE id = ?
  `);
  const deleteStmt = db.prepare<[string]>('DELETE FROM jini_media_tasks WHERE id = ?');
  const listAllForOwnerStmt = db.prepare<[string], TaskRow>(
    'SELECT * FROM jini_media_tasks WHERE owner_ref = ? ORDER BY started_at DESC',
  );
  const listInFlightForOwnerStmt = db.prepare<[string], TaskRow>(
    `SELECT * FROM jini_media_tasks WHERE owner_ref = ? AND status NOT IN ('done', 'failed', 'interrupted') ORDER BY started_at DESC`,
  );
  return { getStmt, insertStmt, updateStmt, deleteStmt, listAllForOwnerStmt, listInFlightForOwnerStmt };
}

function createMediaTaskRowWriter(statements: ReturnType<typeof prepareMediaTaskStatements>) {
  const { insertStmt, updateStmt } = statements;
  function writeRow(task: MediaTask, isInsert: boolean): void {
    const progressJson = JSON.stringify(task.progress);
    const fileJson = task.file == null ? null : JSON.stringify(task.file);
    const errorJson = task.error == null ? null : JSON.stringify(task.error);
    const surface = task.surface ?? null;
    const model = task.model ?? null;
    if (isInsert) {
      insertStmt.run(
        task.id,
        task.ownerRef,
        task.status,
        surface,
        model,
        progressJson,
        fileJson,
        errorJson,
        task.startedAt,
        task.endedAt,
        task.createdAt,
        task.updatedAt,
      );
    } else {
      updateStmt.run(task.status, surface, model, progressJson, fileJson, errorJson, task.endedAt, task.updatedAt, task.id);
    }
  }
  return writeRow;
}

function createMediaTaskWriteTransactions(
  db: ReturnType<SqliteSyncOpener>, statements: ReturnType<typeof prepareMediaTaskStatements>,
  writeRow: ReturnType<typeof createMediaTaskRowWriter>,
) {
  const { getStmt } = statements;
  const createTxn = db.transaction((input: MediaTaskCreateInput): MediaTask => {
    if (getStmt.get(input.id)) {
      throw new Error(`media task "${input.id}" already exists`);
    }
    const task = buildNewTask({ input, now: Date.now() });
    writeRow(task, true);
    return task;
  });

  const updateTxn = db.transaction((id: string, patch: MediaTaskPatch): MediaTask | null => {
    const row = getStmt.get(id);
    if (!row) return null;
    const next = applyTaskPatch({ existing: rowToTask(row), patch, now: Date.now() });
    writeRow(next, false);
    return next;
  });
  return { createTxn, updateTxn };
}

function createMediaTaskMethods(
  { db, statements, transactions }: {
    db: ReturnType<SqliteSyncOpener>;
    statements: ReturnType<typeof prepareMediaTaskStatements>;
    transactions: ReturnType<typeof createMediaTaskWriteTransactions>;
  },
): SqliteMediaTaskStore {
  const { getStmt, listAllForOwnerStmt, listInFlightForOwnerStmt, deleteStmt } = statements;
  const { createTxn, updateTxn } = transactions;
  return {
    async create(input: MediaTaskCreateInput): Promise<MediaTask> {
      return createTxn(input);
    },

    async get(id: string): Promise<MediaTask | null> {
      const row = getStmt.get(id);
      return row ? rowToTask(row) : null;
    },

    async update(id: string, patch: MediaTaskPatch): Promise<MediaTask | null> {
      return updateTxn(id, patch);
    },

    async listByOwner(ownerRef: string, options: MediaTaskListOptions = {}): Promise<MediaTask[]> {
      const includeTerminal = options.includeTerminal === true;
      const rows = includeTerminal ? listAllForOwnerStmt.all(ownerRef) : listInFlightForOwnerStmt.all(ownerRef);
      return rows.map(rowToTask);
    },

    async delete(id: string): Promise<void> {
      deleteStmt.run(id);
    },

    async close(): Promise<void> {
      db.close();
    },
  };
}
