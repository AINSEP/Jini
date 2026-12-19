import { executeDdl, sourceChecksum } from '@jini-ai/db/migrate';
import { createSqlFencedOutboxMigration, createSqlFencedOutboxUncertaintyMigration } from '@jini-ai/infra/events/outbox/sql';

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
type Kernel = Parameters<typeof executeDdl>[0]['kernel'];

function step(id: string, ddl: string) {
  return { id, checksum: sourceChecksum({ text: ddl }), up: (kernel: Kernel) => executeDdl({ kernel, ddl }) };
}

/** Steps for a new inbox. Hosts with existing migration ledgers can keep their original steps. */
export function createNotificationMigrations() {
  const ports = { table: notificationOutboxTable, executeDdl, sourceChecksum };
  return [
    step('0001_inbox', inboxDdl),
    createSqlFencedOutboxMigration(ports, { id: '0002_fenced_outbox' }),
    createSqlFencedOutboxUncertaintyMigration(ports, { id: '0003_fenced_uncertainty' }),
    step('0004_retry_attempts', retryDdl),
  ];
}
