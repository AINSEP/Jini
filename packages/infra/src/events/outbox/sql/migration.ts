import type { MigrationStep } from '@jini-ai/core/contracts/storage';
import type { FencedSqlKernel } from './session.js';

// TEXT preserves canonical ISO comparisons and event bytes identically in SQLite and Postgres.
const DDL = `
CREATE TABLE __table__ (
  id TEXT PRIMARY KEY NOT NULL,
  scope TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_digest TEXT NOT NULL,
  event_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'leased', 'dispatching', 'uncertain', 'cancelled', 'delivered', 'denied', 'failed')),
  attempts INTEGER NOT NULL,
  claim_token TEXT NOT NULL,
  lease_expires_at TEXT NOT NULL,
  next_attempt_at TEXT NOT NULL,
  suppressed INTEGER NOT NULL DEFAULT 0,
  evidence_id TEXT,
  resolved_at TEXT,
  UNIQUE (scope, idempotency_key)
);
CREATE INDEX __ready__ ON __table__ (scope, status, next_attempt_at, id);
CREATE INDEX __expired__ ON __table__ (scope, status, lease_expires_at, id);
`;

export function assertFencedTable(table: string): void {
  // Keep derived index identifiers below Postgres' truncation limit in the default database schema.
  if (!/^[a-z_][a-z0-9_]{0,47}$/.test(table)) throw new TypeError('fenced outbox table must be a portable SQL identifier');
}

/** Initial migration for one host-owned table. Inject `executeDdl` and `sourceChecksum` from the host migration runner. */
export function createSqlFencedOutboxMigration<Kernel extends FencedSqlKernel>(
  { table, executeDdl, sourceChecksum }: MigrationDeps<Kernel>, { id = '0000_fenced_outbox' }: { id?: string } = {},
): MigrationStep<Kernel> {
  assertFencedTable(table);
  const names = { __table__: table, __ready__: `${table}_ready`, __expired__: `${table}_expired` };
  // Expand once so a host table named like a placeholder is not interpolated a second time.
  const ddl = DDL.replace(/__(?:table|ready|expired)__/g, key => `"${names[key as keyof typeof names]}"`);
  return { id, checksum: sourceChecksum({ text: ddl }), up: kernel => executeDdl({ kernel, ddl }) };
}

type MigrationDeps<Kernel> = {
  table: string; executeDdl(input: { kernel: Kernel; ddl: string }): Promise<void>;
  sourceChecksum(input: { text: string }): string;
};

/** Append this step after the initial table migration without changing the first step's checksum. */
export function createSqlFencedOutboxUncertaintyMigration<Kernel extends FencedSqlKernel>(
  { table, executeDdl, sourceChecksum }: MigrationDeps<Kernel>, { id = '0001_fenced_outbox_uncertainty' }: { id?: string } = {},
): MigrationStep<Kernel> {
  assertFencedTable(table);
  const ddl = `ALTER TABLE "${table}" ADD COLUMN unresolved_attempt INTEGER;`;
  return { id, checksum: sourceChecksum({ text: ddl }), up: kernel => executeDdl({ kernel, ddl }) };
}
