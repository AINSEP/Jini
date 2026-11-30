import { sql, type Kysely } from 'kysely';
import type { MigrationStep, StorageKernel } from '@jini-ai/core/contracts/storage';

/** Existing unclassified routines retain their historical person-owned behavior. Hosts must
 * supply trusted creator provenance on new writes rather than infer it from caller input. */
export const SQLITE_ROUTINE_CREATOR_KIND_SCHEMA = `ALTER TABLE jini_routines
  ADD COLUMN created_by_kind TEXT NOT NULL DEFAULT 'person' CHECK (created_by_kind IN ('agent','person'))`;

export function jiniRoutineCreatorKind(
  { checksum }: { checksum: string }, _optional = {},
): MigrationStep<StorageKernel<Kysely<unknown>, unknown>> {
  return {
    id: '0002_jini_routine_creator_kind', checksum,
    async up(kernel) {
      await kernel.run(db => sql.raw(SQLITE_ROUTINE_CREATOR_KIND_SCHEMA).execute(db));
    },
  };
}
