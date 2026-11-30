import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import Database from 'better-sqlite3';
import type { EntryRecord } from '@jini-ai/cms/entries';
import { openAppDatabase } from '../db.ts';
import { NOTE_TYPE, WORKSPACE_ID } from '../ports.ts';

export function sampleEntry({ id }: { id: string }, overrides: Partial<EntryRecord> = {}): EntryRecord {
  return {
    id, workspaceId: WORKSPACE_ID, type: NOTE_TYPE, slug: id, status: 'draft', title: `Title ${id}`,
    bodyJson: { text: 'A body\nwith two lines' }, fieldsJson: { ext: { site: {} } }, publishedAt: null,
    createdAt: '2026-11-01T10:00:00.000Z', updatedAt: '2026-11-02T10:00:00.000Z', version: 7,
    ...overrides,
  };
}

export function inspectDatabase<T>({ filePath, read }: { filePath: string; read: (db: Database.Database) => T }): T {
  const db = new Database(filePath);
  try { return read(db); } finally { db.close(); }
}

/** The persisted round-one format, independent of the bootstrap being tested. */
function seedLegacy({ filePath, entries }: { filePath: string; entries: readonly EntryRecord[] }): void {
  inspectDatabase({ filePath, read(db) {
    db.exec(`CREATE TABLE p_notes_app__entries (
      id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, type TEXT NOT NULL, slug TEXT NOT NULL,
      status TEXT NOT NULL, updated_at TEXT NOT NULL, record_json TEXT NOT NULL
    );
    CREATE UNIQUE INDEX entries_slug ON p_notes_app__entries (workspace_id, type, slug);
    CREATE TABLE host_marker (value TEXT NOT NULL);
    INSERT INTO host_marker VALUES ('keep me');`);
    const insert = db.prepare('INSERT INTO p_notes_app__entries VALUES (?, ?, ?, ?, ?, ?, ?)');
    for (const entry of entries) insert.run(entry.id, entry.workspaceId, entry.type, entry.slug, entry.status, entry.updatedAt, JSON.stringify(entry));
  } });
}

export function databaseFixture({ t }: { t: TestContext }, { legacy }: { legacy?: readonly EntryRecord[] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'notes-sql-test-'));
  const filePath = join(dir, 'notes.db');
  const openConnections = new Set<() => void>();
  t.after(() => {
    for (const close of openConnections) close();
    rmSync(dir, { recursive: true, force: true });
  });
  if (legacy !== undefined) seedLegacy({ filePath, entries: legacy });
  return { filePath, async open() {
    const database = await openAppDatabase({ filePath });
    const close = () => {
      assert.equal(openConnections.delete(close), true, 'test must close each connection once');
      database.close();
    };
    openConnections.add(close);
    return { ...database, close };
  } };
}
