import type { DatabaseSync } from 'node:sqlite';
import { createSyncSqliteFencedEnqueue } from '../events/outbox/sql/index.js';
import type { FencedOutboxPort, FencedOutboxStatus } from '../events/outbox/index.js';
import { notificationOutboxTable as table } from './migrations.js';

export const notificationSeverities = ['critical', 'high', 'normal', 'low'] as const;
export type NotificationSeverity = typeof notificationSeverities[number];

export interface NotificationEvent {
  id: string;
  name: string;
  at: number;
  title: string;
  body: string;
  severity: NotificationSeverity;
}

export interface QuietHours { start: string; end: string }

export interface NotificationPreferences<T extends string> {
  triggers: Record<T, boolean>;
  quietHours: QuietHours | null;
}

export type DeliveryStatus = FencedOutboxStatus;
export type NotificationEntry<E> = { event: E; readAt: number | null; status: DeliveryStatus; attempts: number };
type Scope = { channel: string };
type Page = Scope & { limit: number };

export interface NotificationStore<E extends NotificationEvent> {
  outbox: FencedOutboxPort<E>;
  purgeTerminal?(input: { before: number; dryRun?: boolean }): number;
  record(input: { event: E; channels: readonly string[]; now: number }): boolean;
  getPreferences(): NotificationPreferences<E['name']> | undefined;
  putPreferences(input: { preferences: NotificationPreferences<E['name']> }): void;
  list(input: Page): NotificationEntry<E>[];
  find(input: Scope & { id: string }): E | undefined;
  urgent(input: Page): { critical: number; high: number; events: E[] };
  unreadCount(input: Scope): number;
  markRead(input: Scope & { id?: string; at: number }): boolean;
  eventForDelivery(input: Scope & { deliveryId: string }): E | undefined;
  retry(input: Scope & { id: string; now: number }): boolean;
}

const scoped = `FROM notifications_events e JOIN ${table} d ON d.idempotency_key = e.id WHERE d.scope = ?`;

function decode<E>(row: { event?: unknown } | undefined): E | undefined {
  return row && JSON.parse(row.event as string) as E;
}

function bindUrgent<E extends NotificationEvent>(db: DatabaseSync): NotificationStore<E>['urgent'] {
  const severity = "json_extract(e.event, '$.severity')";
  const unread = `${scoped} AND e.read_at IS NULL AND ${severity} IN ('critical', 'high')`;
  const count = db.prepare(`SELECT ${severity} AS severity, count(*) AS count ${unread} GROUP BY ${severity}`);
  const recent = db.prepare(`SELECT e.event ${unread} ORDER BY ${severity}, e.at DESC, e.id DESC LIMIT ?`);
  return ({ channel, limit }) => {
    const counts = { critical: 0, high: 0 };
    for (const row of count.all(channel) as { severity: keyof typeof counts; count: number }[]) counts[row.severity] = row.count;
    return { ...counts, events: recent.all(channel, limit).map(row => JSON.parse(row.event as string) as E) };
  };
}

function bindInbox<E extends NotificationEvent>(db: DatabaseSync) {
  const entries = db.prepare(`SELECT e.event, e.read_at AS readAt, d.status,
    d.attempts + d.attempts_before_retry AS attempts ${scoped} ORDER BY e.at DESC, e.id DESC LIMIT ?`);
  const count = db.prepare(`SELECT count(*) AS unread ${scoped} AND e.read_at IS NULL`);
  const byDelivery = db.prepare(`SELECT e.event ${scoped} AND d.id = ?`);
  const byEvent = db.prepare(`SELECT e.event ${scoped} AND e.id = ?`);
  const markRead = db.prepare(`UPDATE notifications_events SET read_at = ? WHERE read_at IS NULL
    AND id IN (SELECT idempotency_key FROM ${table} WHERE scope = ? AND idempotency_key = coalesce(?, idempotency_key))`);
  return {
    list: ({ channel, limit }: Page) => (entries.all(channel, limit) as NotificationEntry<string>[]).map(({ event, ...entry }) =>
      ({ ...entry, event: JSON.parse(event) as E })),
    unreadCount: ({ channel }: Scope) => Number(count.get(channel)?.unread),
    find: ({ channel, id }: Scope & { id: string }) => decode<E>(byEvent.get(channel, id)),
    eventForDelivery: ({ channel, deliveryId }: Scope & { deliveryId: string }) => decode<E>(byDelivery.get(channel, deliveryId)),
    markRead: ({ channel, id, at }: Scope & { id?: string; at: number }) => Boolean(markRead.run(at, channel, id ?? null).changes),
    urgent: bindUrgent<E>(db),
  };
}

type Transaction = <T>(required: { db: DatabaseSync; work: () => T }, options: { mode: 'savepoint' }) => T;

function bindRecord<E extends NotificationEvent>(db: DatabaseSync, createId: () => string, transaction: Transaction): NotificationStore<E>['record'] {
  const insertEvent = db.prepare('INSERT INTO notifications_events (id, event, at) VALUES (?, ?, ?) ON CONFLICT(id) DO NOTHING');
  const enqueue = createSyncSqliteFencedEnqueue<E>({ db, table, createId });
  return ({ event, channels, now }) => transaction({ db, work: () => {
    // Replays keep the original inbox item and its original delivery IDs.
    if (!insertEvent.run(event.id, JSON.stringify(event), event.at).changes) return false;
    const nextAttemptAt = new Date(now).toISOString();
    for (const scope of channels) {
      const receipt = enqueue({ intent: { scope, idempotencyKey: event.id, event }, nextAttemptAt });
      // An event and all its deliveries must agree before any of their writes can commit.
      if (receipt.status === 'conflict') throw new Error('Notification delivery conflicts with the inbox event.');
    }
    return true;
  } }, { mode: 'savepoint' });
}

/** Use the host's migrated notification tables and fenced worker on the borrowed SQLite handle. */
export function createSqliteNotificationStore<E extends NotificationEvent>({ db, createId, outbox, transaction }: {
  db: DatabaseSync; createId: () => string; outbox: FencedOutboxPort<E>; transaction: Transaction;
}): NotificationStore<E> & Required<Pick<NotificationStore<E>, 'purgeTerminal'>> {
  const get = db.prepare('SELECT value FROM notifications_preferences WHERE slot = 1');
  const put = db.prepare(`INSERT INTO notifications_preferences(slot, value) VALUES (1, ?)
    ON CONFLICT(slot) DO UPDATE SET value = excluded.value`);
  const retry = db.prepare(`UPDATE ${table} SET status = 'pending', next_attempt_at = ?,
    attempts_before_retry = attempts_before_retry + attempts, attempts = 0 WHERE scope = ? AND idempotency_key = ? AND status = 'failed'`);
  return {
    outbox,
    purgeTerminal: bindTerminalCleanup(db, transaction),
    record: bindRecord<E>(db, createId, transaction),
    ...bindInbox<E>(db),
    getPreferences: () => {
      const row = get.get();
      return row && JSON.parse(row.value as string) as NotificationPreferences<E['name']>;
    },
    putPreferences: ({ preferences }) => { put.run(JSON.stringify(preferences)); },
    retry: ({ channel, id, now }) => Boolean(retry.run(new Date(now).toISOString(), channel, id).changes),
  };
}


function bindTerminalCleanup(db: DatabaseSync, transaction: Transaction): NonNullable<NotificationStore<NotificationEvent>['purgeTerminal']> {
  // The lease expiry is an upper bound on the finish time. Keep unread items and retain each inbox
  // item in every channel until all its deliveries are terminal and old enough.
  const candidates = `SELECT e.id FROM notifications_events e WHERE e.at < ? AND e.read_at < ?
    AND NOT EXISTS (SELECT 1 FROM ${table} d WHERE d.idempotency_key=e.id AND (
      d.status NOT IN ('cancelled','delivered','denied','failed') OR d.lease_expires_at >= ?
      OR d.next_attempt_at >= ? OR COALESCE(d.resolved_at, '') >= ? OR d.unresolved_attempt IS NOT NULL
      OR d.evidence_id IS NOT NULL))
    ORDER BY e.at, e.id LIMIT 1000`;
  const find = db.prepare(candidates);
  const removeDeliveries = db.prepare(`DELETE FROM ${table} WHERE idempotency_key = ?`);
  const removeEvent = db.prepare('DELETE FROM notifications_events WHERE id = ?');
  return ({ before, dryRun = false }) => transaction({ db, work: () => {
    const cutoff = new Date(before).toISOString();
    const targets = find.all(before, before, cutoff, cutoff, cutoff) as { id: string }[];
    // A measurement never alters inbox rows or retry receipts.
    if (dryRun) return targets.length;
    for (const { id } of targets) {
      removeDeliveries.run(id);
      removeEvent.run(id);
    }
    return targets.length;
  } }, { mode: 'savepoint' });
}
