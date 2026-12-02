import type { Database as SqliteDatabase } from 'better-sqlite3';
import { LEGACY_CHAT_DDL } from '../schema.js';

/** Use the host's projects table and real foreign keys, including cascading deletes. */
export function legacyFixture({ db }: { db: SqliteDatabase }): SqliteDatabase {
  db.pragma('foreign_keys = ON');
  db.exec('CREATE TABLE projects (id TEXT PRIMARY KEY); INSERT INTO projects VALUES (\'p\'), (\'other\');');
  db.exec(LEGACY_CHAT_DDL);
  return db;
}
