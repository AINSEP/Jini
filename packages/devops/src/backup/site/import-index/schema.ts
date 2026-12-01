import type { SqliteSyncClient } from '@jini-ai/core/contracts/storage';
import { ImportHistoryUnavailable, SQLITE_MESSAGES, IMPORT_HISTORY_NEWER_MESSAGE } from './errors.js';
import { IMPORT_INDEX_V1_DDL } from './migrations/site-imports-v1.js';
import { IMPORT_INDEX_MIGRATION_CHECKSUMS } from './migrations/checksums.js';

const steps = [{ id: 'site-imports-v1', checksum: IMPORT_INDEX_MIGRATION_CHECKSUMS['site-imports-v1'], ddl: IMPORT_INDEX_V1_DDL }] as const;

export function migrateImportIndex({ db, clock }: { db: SqliteSyncClient; clock: { nowMs(): number } }, _optional: Record<string, never> = {}): void {
  const version = Number(db.pragma('user_version', { simple: true }));
  if (version > 1) throw new ImportHistoryUnavailable({ code: 'IMPORT_HISTORY_NEWER', status: 503, message: IMPORT_HISTORY_NEWER_MESSAGE });
  if (version === 0) db.transaction(() => {
    const current = Number(db.pragma('user_version', { simple: true }));
    if (current !== 0) return;
    for (const step of steps) {
      db.exec(step.ddl);
      db.prepare('INSERT INTO site_import_migrations(id,checksum,applied_at) VALUES(?,?,?)').run(step.id, step.checksum, clock.nowMs());
    }
    db.prepare('INSERT INTO meta VALUES(?,?)').run('schema', 'site-imports-v1');
  }).immediate();
  assertReadableSchema({ db });
}

// A reader never migrates, so it must prove the file is exactly the schema this build understands.
export function assertReadableSchema({ db }: { db: SqliteSyncClient }, _optional: Record<string, never> = {}): void {
  const version = Number(db.pragma('user_version', { simple: true }));
  if (version > 1) throw new ImportHistoryUnavailable({ code: 'IMPORT_HISTORY_NEWER', status: 503, message: IMPORT_HISTORY_NEWER_MESSAGE });
  if (version !== 1) throw new ImportHistoryUnavailable({ code: 'IMPORT_HISTORY_DAMAGED', status: 503, message: SQLITE_MESSAGES.damaged });
  const applied = db.prepare<[], { id: string; checksum: string }>('SELECT id, checksum FROM site_import_migrations ORDER BY id').all();
  const schema = db.prepare<[], { value: string }>("SELECT value FROM meta WHERE key='schema'").get();
  const ledgerMatches = applied.length === 1 && applied[0]!.id === 'site-imports-v1' && applied[0]!.checksum === IMPORT_INDEX_MIGRATION_CHECKSUMS['site-imports-v1'];
  if (!ledgerMatches || schema?.value !== 'site-imports-v1') throw new ImportHistoryUnavailable({ code: 'IMPORT_HISTORY_DAMAGED', status: 503, message: SQLITE_MESSAGES.damaged });
}
