import { sql, type Kysely } from 'kysely';
import type { MigrationStep, StorageKernel } from '@jini-ai/core/contracts/storage';

/**
 * @file Step 0003 of the routine sidecar's history: every column the shared scheduler needs, added in
 * one step so it is written once (design: ADS-memory/reports/shared-scheduler-design-2026-12-14.md
 * §3.1 "Persistence"). Phase 1 reads and writes only `missed_run`, `tenant`, `missed_count` and
 * `last_slot_at`; the other columns and both tables stay empty until the later phases use them.
 *
 * - Every added column is nullable or has a default, so existing rows read back unchanged.
 * - `last_slot_at` is not in §3.1's list. A skipped run row records its window as
 *   `{ missedCount, firstSlotAt, lastSlotAt }`: `slot_at` holds the first slot, `missed_count`
 *   the count, and `last_slot_at` the last one.
 * - `jini_routine_spends` has `created_at`, which §3.1 also leaves out: the per-period cap sums
 *   reserved spends too, and a reserved spend has no `settled_at` to place it in a period.
 * - The spend ledger has no foreign key to `jini_routine_runs`: history pruning deletes old runs,
 *   and a record of money paid out must outlive them. Run entries do cascade with their run.
 */
export const SQLITE_ROUTINE_JOBS_SCHEMA = `
ALTER TABLE jini_routines ADD COLUMN job_json TEXT;
ALTER TABLE jini_routines ADD COLUMN missed_run TEXT NOT NULL DEFAULT 'catch-up-one'
  CHECK (missed_run IN ('catch-up-one','skip'));
ALTER TABLE jini_routines ADD COLUMN limits_json TEXT;
ALTER TABLE jini_routines ADD COLUMN delivery_json TEXT;
ALTER TABLE jini_routines ADD COLUMN grants_json TEXT;
ALTER TABLE jini_routines ADD COLUMN spend_json TEXT;
ALTER TABLE jini_routines ADD COLUMN anchor_json TEXT;
ALTER TABLE jini_routines ADD COLUMN import_issue TEXT;
ALTER TABLE jini_routines ADD COLUMN tenant TEXT;
CREATE INDEX jini_routines_tenant ON jini_routines(scope,tenant,created_at,id) WHERE deleted_at IS NULL;
ALTER TABLE jini_routine_runs ADD COLUMN refs_json TEXT;
ALTER TABLE jini_routine_runs ADD COLUMN missed_count INTEGER;
ALTER TABLE jini_routine_runs ADD COLUMN last_slot_at INTEGER;
ALTER TABLE jini_routine_runs ADD COLUMN sequence INTEGER;
ALTER TABLE jini_routine_runs ADD COLUMN tokens INTEGER;
ALTER TABLE jini_routine_runs ADD COLUMN cost_micros INTEGER;
ALTER TABLE jini_routine_runs ADD COLUMN spent_micros INTEGER;
CREATE TABLE jini_routine_run_entries (
  scope TEXT NOT NULL, run_id TEXT NOT NULL, sequence INTEGER NOT NULL, level TEXT NOT NULL,
  text TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (scope,run_id,sequence),
  FOREIGN KEY (scope,run_id) REFERENCES jini_routine_runs(scope,id) ON DELETE CASCADE
);
CREATE TABLE jini_routine_spends (
  scope TEXT NOT NULL, spend_id TEXT NOT NULL, routine_id TEXT NOT NULL, run_id TEXT NOT NULL,
  tool_id TEXT NOT NULL, quote_id TEXT NOT NULL, reserved_micros INTEGER NOT NULL,
  amount_micros INTEGER, currency TEXT NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('auto-approved','approved','declined','cap-reached')),
  state TEXT NOT NULL CHECK (state IN ('reserved','settled','released','needs-review')),
  created_at INTEGER NOT NULL, settled_at INTEGER, PRIMARY KEY (scope,spend_id)
);
CREATE INDEX jini_routine_spend_period ON jini_routine_spends(scope,routine_id,created_at);
CREATE INDEX jini_routine_spend_run ON jini_routine_spends(scope,run_id);
`;

export function jiniRoutineJobs(
  { checksum }: { checksum: string }, _optional = {},
): MigrationStep<StorageKernel<Kysely<unknown>, unknown>> {
  return {
    id: '0003_jini_routine_jobs', checksum,
    async up(kernel) {
      // The DDL's only string literals are CHECK values with no ';', so splitting on ';' yields whole statements.
      for (const statement of SQLITE_ROUTINE_JOBS_SCHEMA.split(';').filter((part) => part.trim())) {
        await kernel.run((db) => sql.raw(statement).execute(db));
      }
    },
  };
}
