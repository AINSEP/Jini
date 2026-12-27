import { sql, type Kysely } from 'kysely';
import type { MigrationStep, StorageKernel } from '@jini-ai/core/contracts/storage';

export const SQLITE_ROUTINE_REPORTED_MATCHES_SCHEMA = `
ALTER TABLE jini_routines ADD COLUMN reported_match_keys TEXT;
`;

export function jiniRoutineReportedMatches({ checksum }: { checksum: string }): MigrationStep<StorageKernel<Kysely<unknown>, unknown>> {
  return {
    id: '0005_jini_routine_reported_matches', checksum,
    async up(kernel) {
      await kernel.run(db => sql.raw(SQLITE_ROUTINE_REPORTED_MATCHES_SCHEMA).execute(db));
    },
  };
}
