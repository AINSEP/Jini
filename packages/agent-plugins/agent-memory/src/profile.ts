import { runMemoryMigrations } from './schema.js';
import type { MemorySqliteDb } from './sqlite.js';
import { authorId, invalid, nonblank, safeValue } from './validation.js';

export const PROFILE_BYTES = 2048;

/** Profiles contain durable user facts and preferences. The app supplies the authenticated user ID. */
export function createMemoryProfiles(db: MemorySqliteDb) {
  runMemoryMigrations(db, [{
    id: 3,
    run(connection) {
      connection.exec(`CREATE TABLE mem_profiles (
        user_id TEXT PRIMARY KEY,
        facts TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      ) STRICT`);
    },
  }]);
  const read = db.prepare<[string], { facts: string }>('SELECT facts FROM mem_profiles WHERE user_id = ?');
  const write = db.prepare<[string, string, number]>(`
    INSERT INTO mem_profiles(user_id, facts, updated_at) VALUES(?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET facts = excluded.facts, updated_at = excluded.updated_at
  `);
  return {
    read(userId: string): readonly string[] {
      const row = read.get(authorId(userId));
      return row ? JSON.parse(row.facts) as string[] : [];
    },
    save(userId: string, facts: readonly string[], maxBytes = PROFILE_BYTES): readonly string[] {
      if (!Array.isArray(facts) || facts.length > 32) return invalid('A profile needs a list of up to 32 facts.');
      const cleaned = facts.map(fact => safeValue(nonblank(fact, 'Profile fact', 1024)));
      const json = JSON.stringify(cleaned);
      if (Buffer.byteLength(json) > maxBytes) return invalid(`The profile must fit in ${maxBytes} UTF-8 bytes.`);
      write.run(authorId(userId), json, Date.now());
      return cleaned;
    },
  };
}

export type MemoryProfiles = ReturnType<typeof createMemoryProfiles>;
