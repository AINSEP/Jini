import type { OwnerSettingsAccess, OwnerSettingsStore } from './owner-settings.js';

/** Minimal synchronous SQLite connection, compatible with Node SQLite and better-sqlite3. */
export interface OwnerSettingsSqliteConnection {
  exec(sql: string): unknown;
  prepare(sql: string): {
    get(...parameters: string[]): unknown;
    run(...parameters: string[]): unknown;
  };
}

/** Persist JSON settings per owner, workspace and key on a host-owned connection.
 * @example createSqliteOwnerSettings({ db }).get({ ownerId, workspaceId, key: 'preferences' });
 */
export function createSqliteOwnerSettings(
  { db }: { db: OwnerSettingsSqliteConnection },
  { table = 'owner_settings' }: { table?: string } = {},
): OwnerSettingsStore {
  // Only bound values reach SQL, except for the explicitly validated table identifier.
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(table)) throw new TypeError('Invalid owner settings table name.');
  const name = '"' + table + '"';
  db.exec(`CREATE TABLE IF NOT EXISTS ${name} (
    owner_id TEXT NOT NULL, workspace_id TEXT NOT NULL, key TEXT NOT NULL, value_json TEXT NOT NULL,
    PRIMARY KEY (owner_id, workspace_id, key)
  )`);
  const read = db.prepare(`SELECT value_json FROM ${name} WHERE owner_id = ? AND workspace_id = ? AND key = ?`);
  const write = db.prepare(`INSERT INTO ${name} (owner_id, workspace_id, key, value_json) VALUES (?, ?, ?, ?)
    ON CONFLICT (owner_id, workspace_id, key) DO UPDATE SET value_json = excluded.value_json`);
  const settings: OwnerSettingsAccess = {
    get({ ownerId, workspaceId, key }) {
      const row = read.get(ownerId, workspaceId, key) as { value_json: string } | undefined;
      return row === undefined ? undefined : JSON.parse(row.value_json) as unknown;
    },
    set({ ownerId, workspaceId, key, value }) {
      const encoded = JSON.stringify(value);
      // Missing and JSON null are distinct, and undefined cannot be stored as JSON.
      if (encoded === undefined) throw new TypeError('Owner settings require a JSON value.');
      write.run(ownerId, workspaceId, key, encoded);
    },
  };
  return { ...settings, transaction: run => sqliteTransaction(db, () => run(settings)) };
}

function sqliteTransaction<T>(db: OwnerSettingsSqliteConnection, run: () => T): T {
  // Acquire the writer lock before reading the latch to prevent a lost update across connections.
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = run();
    // An async callback would otherwise continue after the transaction has already committed.
    if (result instanceof Promise) throw new TypeError('Owner settings transactions must be synchronous.');
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
