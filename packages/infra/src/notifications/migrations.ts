import type { MigrationStep } from '@jini-ai/core/contracts/storage';
import { outboxRequestDigest } from '../events/outbox/request-digest.js';
import type { FencedSqlKernel } from '../events/outbox/sql/session.js';
import { createSqlFencedOutboxMigration, createSqlFencedOutboxUncertaintyMigration } from '../events/outbox/sql/migration.js';

export const notificationOutboxTable = 'notifications_fenced_outbox';

const inboxDdl = `
CREATE TABLE notifications_events (
  id TEXT PRIMARY KEY, event TEXT NOT NULL CHECK (json_valid(event)), at INTEGER NOT NULL, read_at INTEGER
) STRICT;
CREATE INDEX notifications_recent ON notifications_events(at DESC, id DESC);
CREATE INDEX notifications_unread ON notifications_events(id) WHERE read_at IS NULL;
CREATE INDEX notifications_urgent ON notifications_events(json_extract(event, '$.severity'), at DESC, id DESC)
  WHERE read_at IS NULL AND json_extract(event, '$.severity') IN ('critical', 'high');
CREATE TABLE notifications_preferences (
  slot INTEGER PRIMARY KEY CHECK (slot = 1), value TEXT NOT NULL CHECK (json_valid(value))
) STRICT;`;
const retryDdl = `ALTER TABLE ${notificationOutboxTable} ADD COLUMN attempts_before_retry INTEGER NOT NULL DEFAULT 0;`;
type MigrationPorts<K extends FencedSqlKernel> = {
  executeDdl(input: { kernel: K; ddl: string }): Promise<void>;
  sourceChecksum(input: { text: string }): string;
};

const legacyInboxDdl = `
CREATE TABLE IF NOT EXISTS notifications_events (
  id TEXT PRIMARY KEY, event TEXT NOT NULL CHECK (json_valid(event)), at INTEGER NOT NULL, read_at INTEGER
) STRICT;
CREATE INDEX IF NOT EXISTS notifications_recent ON notifications_events(at DESC, id DESC);
CREATE INDEX IF NOT EXISTS notifications_unread ON notifications_events(id) WHERE read_at IS NULL;
UPDATE notifications_events SET event = json_set(event, '$.severity', 'normal')
  WHERE json_type(event, '$.severity') IS NULL;
CREATE INDEX IF NOT EXISTS notifications_urgent ON notifications_events(json_extract(event, '$.severity'), at DESC, id DESC)
  WHERE read_at IS NULL AND json_extract(event, '$.severity') IN ('critical', 'high');
CREATE TABLE IF NOT EXISTS notifications_preferences (
  slot INTEGER PRIMARY KEY CHECK (slot = 1), value TEXT NOT NULL CHECK (json_valid(value))
) STRICT;`;

// Persisted checksums from the legacy SQLite notification history.
const legacyInboxChecksum = 'b2b345544664b3b1b7f00b17bccf2b16b110cd32660af8939745adb7afd3fa98';
const legacyDeliveriesChecksum = '73f6f7bd426710c1935008ecf9b4e4b6a6fed556173645c12b1fd75aea2ff363';

type LegacyDelivery = {
  id: string; event_id: string; channel: string; status: string; attempts: number;
  attempts_at_retry: number; next_at: number; claim_token: string | null; lease_expires_at: number | null;
};

function adoptDelivery(row: LegacyDelivery & { event: string | null }) {
  // An orphan cannot appear in the new inbox. Abort the copy instead of silently losing it.
  if (row.event === null) throw new Error('Legacy notification delivery has no inbox event.');
  const attempts = row.attempts - row.attempts_at_retry;
  return {
    id: row.id, scope: row.channel, idempotency_key: row.event_id,
    event_json: row.event, request_digest: outboxRequestDigest({ request: JSON.parse(row.event) }),
    status: row.status, attempts, attempts_before_retry: row.attempts_at_retry,
    // Fenced rows require a token and timestamp even when they have no active lease.
    claim_token: row.claim_token ?? '', lease_expires_at: new Date(row.lease_expires_at ?? 0).toISOString(),
    next_attempt_at: new Date(row.next_at).toISOString(),
    // Reconciliation must keep the original unresolved attempt across migration.
    unresolved_attempt: row.status === 'uncertain' ? attempts : null,
  };
}

async function adoptLegacyDeliveries(kernel: FencedSqlKernel): Promise<void> {
  await kernel.run(async connection => {
    const db = connection.withTables<{
      sqlite_schema: { name: string; type: string };
      notifications_outbox: LegacyDelivery;
      notifications_events: { id: string; event: string };
      [notificationOutboxTable]: ReturnType<typeof adoptDelivery>;
    }>();
    const legacyTable = await db.selectFrom('sqlite_schema').select('name')
      .where('type', '=', 'table').where('name', '=', 'notifications_outbox').executeTakeFirst();
    // Upgrades that already moved their deliveries have no legacy table to read.
    if (!legacyTable) return;
    const deliveries = await db.selectFrom('notifications_outbox as delivery')
      .leftJoin('notifications_events as inbox', 'inbox.id', 'delivery.event_id')
      .selectAll('delivery').select('inbox.event').execute();
    for (const row of deliveries) {
      // A fenced delivery may have advanced since it was first copied. Preserve its newer state.
      await db.insertInto(notificationOutboxTable).values(adoptDelivery(row))
        .onConflict(conflict => conflict.columns(['scope', 'idempotency_key']).doNothing()).execute();
    }
  });
}

/**
 * Steps for a new inbox. Hosts with existing migration ledgers can keep their original steps.
 *
 * Pass `history: 'legacy'` for the older SQLite notification ledger or unledgered inbox.
 */
export function createNotificationMigrations<K extends FencedSqlKernel>(
  { executeDdl, sourceChecksum }: MigrationPorts<K>,
  { history = 'standard' }: { history?: 'standard' | 'legacy' } = {},
): MigrationStep<K>[] {
  const ports = { table: notificationOutboxTable, executeDdl, sourceChecksum };
  const step = (id: string, ddl: string, checksum = sourceChecksum({ text: ddl })): MigrationStep<K> => ({
    id, checksum, up: kernel => executeDdl({ kernel, ddl }),
  });
  const deliveryIndex = (id: string) => step(id, `CREATE INDEX notifications_delivery_event ON ${notificationOutboxTable}(idempotency_key);`);
  const fenced = [
    createSqlFencedOutboxMigration(ports, { id: '0002_fenced_outbox' }),
    createSqlFencedOutboxUncertaintyMigration(ports, { id: '0003_fenced_uncertainty' }),
  ];
  // The standard history must still agree with ledgers created by earlier versions of this entry.
  if (history === 'standard') return [step('0001_inbox', inboxDdl), ...fenced, step('0004_retry_attempts', retryDdl), deliveryIndex('0005_delivery_event_index')];

  return [
    step('0001_inbox', legacyInboxDdl, legacyInboxChecksum),
    ...fenced,
    {
      id: '0004_legacy_deliveries', checksum: legacyDeliveriesChecksum,
      async up(kernel) {
        await executeDdl({ kernel, ddl: retryDdl });
        await adoptLegacyDeliveries(kernel);
      },
    },
    {
      // A previous runtime may already have recorded 0004 before an older build recreated the table.
      id: '0005_adopt_legacy_deliveries',
      checksum: sourceChecksum({ text: 'Copy missing legacy notification deliveries with original IDs, state, fences and retry counts.' }),
      up: adoptLegacyDeliveries,
    },
    deliveryIndex('0006_delivery_event_index'),
  ];
}
