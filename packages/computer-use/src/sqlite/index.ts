/** SQLite adapters for the audit and settings ports. Table names and columns are fixed, so existing rows are read in place. */
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { ComputerAuditPort } from '../audit.js';
import type { ComputerUseAudit } from '../contracts.js';
import type { ComputerSettingsPort } from '../ports.js';

/** Opening marks rows left in flight by a previous process as interrupted, so call this once at startup. */
export function createSqliteComputerAudit(db: DatabaseSync): ComputerAuditPort {
  db.exec(`CREATE TABLE IF NOT EXISTS computer_use_audit (
    id TEXT PRIMARY KEY, at INTEGER NOT NULL, operation TEXT NOT NULL, app TEXT NOT NULL,
    status TEXT NOT NULL, thumbnail TEXT
  ) STRICT`);
  const insert = db.prepare('INSERT INTO computer_use_audit VALUES (?, ?, ?, ?, ?, ?)');
  const update = db.prepare('UPDATE computer_use_audit SET status = ?, thumbnail = ? WHERE id = ?');
  const select = db.prepare('SELECT * FROM computer_use_audit ORDER BY rowid DESC LIMIT 24');
  db.exec("UPDATE computer_use_audit SET status = 'interrupted' WHERE status = 'started'");
  return {
    start(operation, app) {
      const id = randomUUID();
      insert.run(id, Date.now(), operation, app, 'started', null);
      return id;
    },
    finish: (id, status, thumbnail) => { update.run(status, thumbnail, id); },
    recent: () => select.all() as unknown as ComputerUseAudit[],
  };
}

/** `pluginKey` is the row key: pass the one already stored, or the saved provider choice is not found. */
export function createSqliteComputerSettings(db: DatabaseSync, pluginKey: string): ComputerSettingsPort {
  db.exec('CREATE TABLE IF NOT EXISTS computer_use_settings (plugin TEXT PRIMARY KEY, provider TEXT NOT NULL) STRICT');
  const select = db.prepare('SELECT provider FROM computer_use_settings WHERE plugin = ?');
  const upsert = db.prepare('INSERT INTO computer_use_settings VALUES (?, ?) ON CONFLICT(plugin) DO UPDATE SET provider = excluded.provider');
  return {
    load: () => (select.get(pluginKey) as { provider: string } | undefined)?.provider,
    save: (provider) => { upsert.run(pluginKey, provider); },
  };
}
