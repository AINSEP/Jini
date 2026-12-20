import { sql, type Kysely } from 'kysely';
import type { MigrationStep, StorageKernel } from '@jini-ai/core/contracts/storage';

export const SQLITE_ROUTINE_AHEAD_SCHEMA = `
ALTER TABLE jini_routine_leases ADD COLUMN holder_version INTEGER;
ALTER TABLE jini_routine_leases ADD COLUMN requested_version INTEGER;
ALTER TABLE jini_routine_leases ADD COLUMN requested_until INTEGER;
CREATE TABLE jini_routine_ahead (
  scope TEXT NOT NULL, channel_id TEXT NOT NULL, key TEXT NOT NULL, routine_id TEXT NOT NULL,
  slot_at INTEGER NOT NULL, handed_at INTEGER NOT NULL, acked_at INTEGER, notice_json TEXT NOT NULL,
  PRIMARY KEY (scope,channel_id,key)
);
`;

export function jiniRoutineAhead({ checksum }: { checksum: string }): MigrationStep<StorageKernel<Kysely<unknown>, unknown>> {
  return {
    id: '0004_jini_routine_ahead', checksum,
    async up(kernel) {
      for (const statement of SQLITE_ROUTINE_AHEAD_SCHEMA.split(';').filter(part => part.trim())) {
        await kernel.run(db => sql.raw(statement).execute(db));
      }
    },
  };
}
