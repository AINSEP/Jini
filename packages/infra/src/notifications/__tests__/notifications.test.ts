import { DatabaseSync, backup, type SQLInputValue } from 'node:sqlite';
import { sqliteKernel, withSyncSqliteTransaction } from '@jini-ai/db/kernel/sqlite';
import { withOwnedKernelTransaction } from '@jini-ai/db/kernel';
import { executeDdl, migrate, sourceChecksum } from '@jini-ai/db/migrate';
import { createNodeOutboxScheduler, outboxRequestDigest } from '../../events/outbox/index.js';
import { createSqlFencedOutbox } from '../../events/outbox/sql/index.js';
import { expect, test } from 'vitest';
import { createDesktopNotifications, createNotificationMigrations,
  createSqliteNotificationStore, notificationOutboxTable, type NotificationChannel, type NotificationEvent } from '../index.js';

const event = { id: 'event', name: 'notice', title: 'Ready', body: 'The report is ready.', severity: 'high', at: 10 } satisfies NotificationEvent;

function setupKernel(db: DatabaseSync) {
  return sqliteKernel({
    source: {
      name: ':memory:', memory: true,
      get inTransaction() { return db.isTransaction; },
      exec: source => db.exec(source),
      pragma: source => db.prepare(`PRAGMA ${source}`).all(),
      backup: output => backup(db, output),
      close: () => db.close(),
      prepare: source => {
        const statement = db.prepare(source);
        // The kernel uses the better-sqlite3 array convention; node:sqlite takes positional arguments.
        const positional = (parameters: unknown) => parameters as SQLInputValue[];
        return {
          reader: statement.columns().length > 0,
          all: parameters => statement.all(...positional(parameters)),
          run: parameters => statement.run(...positional(parameters)),
          iterate: parameters => statement.iterate(...positional(parameters)),
        };
      },
    },
  });
}

async function setup(db: DatabaseSync) {
  const kernel = setupKernel(db);
  await migrate({ kernel, ledgerTable: 'notification_migrations', steps: createNotificationMigrations({ executeDdl, sourceChecksum }) });
  const outbox = createSqlFencedOutbox<typeof event>({
    kernel, table: notificationOutboxTable, createId: () => 'claim-token',
    runOwnedTransaction: work => withOwnedKernelTransaction({ kernel, work }),
  });
  let next = 0;
  const store = createSqliteNotificationStore({ db, outbox, transaction: withSyncSqliteTransaction, createId: () => `delivery-${++next}` });
  const sent: { deliveryId: string; event: typeof event }[] = [];
  let minute = 23 * 60;
  const ports: Parameters<typeof createDesktopNotifications<typeof event>>[0] = {
    store, defaults: { triggers: { notice: true }, quietHours: null },
    channels: new Map([['desktop', { send: async input => { sent.push(input); return { kind: 'delivered' }; } }]]),
    localMinute: () => minute, eligible: () => true,
    clock: { nowMs: () => 100 }, random: () => 0.5,
    scheduler: createNodeOutboxScheduler({}), logger: { error: () => {} },
  };
  return { store, ports, sent, setMinute: (value: number) => { minute = value; }, service: createDesktopNotifications(ports) };
}

test('rolls back inbox and delivery rows with the producer and deduplicates committed events', async () => {
  using db = new DatabaseSync(':memory:');
  const { service } = await setup(db);
  const failure = new Error('producer rolled back');
  expect(() => withSyncSqliteTransaction({ db, work: () => {
    expect(service.enqueue({ event })).toBe(true);
    expect(service.inbox({ channel: 'desktop', limit: 10 }).unread).toBe(1);
    throw failure;
  } })).toThrow(failure);
  expect(service.inbox({ channel: 'desktop', limit: 10 })).toEqual({ unread: 0, entries: [] });
  expect(service.eventForDelivery({ channel: 'desktop', deliveryId: 'delivery-1' })).toBeUndefined();
  expect(service.enqueue({ event })).toBe(true);
  expect(service.enqueue({ event })).toBe(false);
  expect(service.inbox({ channel: 'desktop', limit: 10 })).toEqual({
    unread: 1, entries: [{ event, readAt: null, status: 'pending', attempts: 0 }],
  });
});

test('persists quiet hours, delivers at the end boundary and resolves a scoped click by stable ID', async () => {
  using db = new DatabaseSync(':memory:');
  const { ports, service, sent, setMinute } = await setup(db);
  const channel = 'desktop';
  service.savePreferences({ preferences: { triggers: { notice: true }, quietHours: { start: '22:00', end: '06:00' } } });
  const reopened = createDesktopNotifications(ports);
  expect(reopened.preferences()).toEqual({ triggers: { notice: true }, quietHours: { start: '22:00', end: '06:00' } });
  expect(reopened.enqueue({ event })).toBe(true);
  expect(await reopened.drain({ channel })).toBe(0);
  setMinute(300);
  expect(await reopened.drain({ channel })).toBe(0);
  expect(sent).toEqual([]);
  setMinute(360);
  expect(await reopened.drain({ channel })).toBe(1);
  expect(sent).toEqual([{ deliveryId: 'delivery-1', event }]);
  expect(reopened.eventForDelivery({ channel: 'other', deliveryId: 'delivery-1' })).toBeUndefined();
  expect(reopened.eventForDelivery({ channel, deliveryId: 'delivery-1' })).toEqual(event);
  expect(reopened.urgent({ channel, limit: 5 })).toEqual({ critical: 0, high: 1, events: [event] });
  expect(reopened.markRead({ channel: 'other', id: event.id })).toBe(false);
  expect(reopened.markRead({ channel, id: event.id })).toBe(true);
  expect(reopened.inbox({ channel, limit: 10 })).toEqual({
    unread: 0, entries: [{ event, readAt: 100, status: 'delivered', attempts: 1 }],
  });
});

test('retries only failed deliveries and keeps the same click ID and total attempt count', async () => {
  using db = new DatabaseSync(':memory:');
  const { ports } = await setup(db);
  const channel = 'desktop';
  const ids: string[] = [];
  const service = createDesktopNotifications({
    ...ports,
    channels: new Map<string, NotificationChannel<typeof event>>([[channel, {
      send: async ({ deliveryId }) => {
        ids.push(deliveryId);
        return { kind: ids.length === 1 ? 'permanent-failure' : 'delivered' };
      },
    }]]),
  });
  expect(service.enqueue({ event })).toBe(true);
  expect(service.retry({ channel, id: event.id })).toBe(false);
  expect(await service.drain({ channel })).toBe(1);
  expect(service.inbox({ channel, limit: 10 }).entries).toEqual([
    { event, status: 'failed', attempts: 1, readAt: null },
  ]);
  expect(service.retry({ channel: 'other', id: event.id })).toBe(false);
  expect(service.retry({ channel, id: event.id })).toBe(true);
  expect(await service.drain({ channel })).toBe(1);
  expect(ids).toEqual(['delivery-1', 'delivery-1']);
  expect(service.inbox({ channel, limit: 10 }).entries).toEqual([
    { event, status: 'delivered', attempts: 2, readAt: null },
  ]);
});

test('applies trigger changes before dispatch and permits explicitly requested notices', async () => {
  using db = new DatabaseSync(':memory:');
  const { ports, sent, service } = await setup(db);
  const channel = 'desktop';
  expect(service.enqueue({ event })).toBe(true);
  service.savePreferences({ preferences: { quietHours: null, triggers: { notice: false } } });
  const next = { ...event, id: 'explicit' };
  expect(service.enqueue({ event: next })).toBe(false);
  expect(await service.drain({ channel })).toBe(1);
  expect(service.inbox({ channel, limit: 10 }).entries).toEqual([
    { event, status: 'denied', attempts: 1, readAt: null },
  ]);
  expect(sent).toEqual([]);
  const explicit = createDesktopNotifications({ ...ports, explicit: notice => notice.id === next.id });
  expect(explicit.enqueue({ event: next, channels: [channel, channel] })).toBe(true);
  expect(await explicit.drain({ channel })).toBe(1);
  expect(sent).toEqual([{ deliveryId: 'delivery-2', event: next }]);
});

test('purges old read notices only after every delivery settles', async () => {
  using db = new DatabaseSync(':memory:');
  const { ports, store, service } = await setup(db);
  const channel = 'desktop';
  store.record({ event: { ...event, id: 'waiting' }, channels: [channel, 'secondary'], now: 100 });
  service.enqueue({ event: { ...event, id: 'unread' } });
  service.enqueue({ event });
  for (let sent = 0; sent < 3; sent++) expect(await service.drain({ channel })).toBe(1);
  expect(service.markRead({ channel, id: 'waiting' })).toBe(true);
  expect(service.markRead({ channel, id: event.id })).toBe(true);
  const before = 86_400_000;
  expect(store.purgeTerminal({ before, dryRun: true })).toBe(1);
  expect(service.inbox({ channel, limit: 10 }).entries).toHaveLength(3);
  expect(store.purgeTerminal({ before })).toBe(1);
  expect(service.inbox({ channel, limit: 10 }).entries.map(({ event }) => event.id).sort()).toEqual(['unread', 'waiting']);
  expect(store.find({ channel: 'secondary', id: 'waiting' })).toBeDefined();
});

const legacyOutboxDdl = `
  CREATE TABLE notifications_outbox (
    id TEXT PRIMARY KEY,
    event_id TEXT NOT NULL REFERENCES notifications_events(id),
    channel TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending','leased','dispatching','delivered','denied','failed','uncertain')),
    attempts INTEGER NOT NULL DEFAULT 0,
    attempts_at_retry INTEGER NOT NULL DEFAULT 0,
    next_at INTEGER NOT NULL,
    claim_token TEXT,
    lease_expires_at INTEGER,
    UNIQUE (event_id, channel)
  ) STRICT;
`;

test('adopts the unledgered inbox without changing read state, preferences or delivery identity', async () => {
  using db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE notifications_events (id TEXT PRIMARY KEY, event TEXT NOT NULL, at INTEGER NOT NULL, read_at INTEGER) STRICT;
    CREATE TABLE notifications_preferences (slot INTEGER PRIMARY KEY, value TEXT NOT NULL) STRICT;
    ${legacyOutboxDdl}
  `);
  const original = { id: event.id, name: event.name, title: event.title, body: event.body, at: event.at };
  const preferences = { triggers: { notice: false }, quietHours: { start: '22:00', end: '06:00' } };
  db.prepare('INSERT INTO notifications_events VALUES (?, ?, ?, ?)').run(event.id, JSON.stringify(original), event.at, 20);
  db.prepare('INSERT INTO notifications_preferences VALUES (1, ?)').run(JSON.stringify(preferences));
  db.prepare('INSERT INTO notifications_outbox VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run('original-id', event.id, 'desktop', 'uncertain', 7, 5, 3000, 'lease-token', 2000);

  const kernel = setupKernel(db);
  const steps = createNotificationMigrations({ executeDdl, sourceChecksum }, { history: 'legacy' });
  const required = { kernel, ledgerTable: 'notification_migrations', steps };
  const options = { atomicity: 'batch', historyCheck: 'ordered-prefix' } as const;
  expect((await migrate(required, options)).applied).toEqual([
    '0001_inbox', '0002_fenced_outbox', '0003_fenced_uncertainty', '0004_legacy_deliveries', '0005_adopt_legacy_deliveries', '0006_delivery_event_index',
  ]);
  expect((await migrate(required, options)).applied).toEqual([]);

  const normalizedEvent = { ...original, severity: 'normal' };
  const outbox = createSqlFencedOutbox<NotificationEvent>({ kernel, table: notificationOutboxTable, createId: () => 'claim-token',
    runOwnedTransaction: work => withOwnedKernelTransaction({ kernel, work }) });
  const store = createSqliteNotificationStore({ db, outbox, transaction: withSyncSqliteTransaction, createId: () => 'unused' });
  expect(store.getPreferences()).toEqual(preferences);
  expect(store.eventForDelivery({ channel: 'desktop', deliveryId: 'original-id' })).toEqual(normalizedEvent);
  expect(store.list({ channel: 'desktop', limit: 10 })).toEqual([
    { event: normalizedEvent, readAt: 20, status: 'uncertain', attempts: 7 },
  ]);
  expect(db.prepare(`SELECT * FROM ${notificationOutboxTable}`).all()).toEqual([{
    id: 'original-id', scope: 'desktop', idempotency_key: event.id, status: 'uncertain',
    event_json: JSON.stringify(normalizedEvent), request_digest: outboxRequestDigest({ request: normalizedEvent }),
    claim_token: 'lease-token', lease_expires_at: '1970-01-01T00:00:02.000Z', next_attempt_at: '1970-01-01T00:00:03.000Z',
    attempts: 2, attempts_before_retry: 5, unresolved_attempt: 2, suppressed: 0, evidence_id: null, resolved_at: null,
  }]);
  expect(db.prepare('SELECT id, attempts FROM notifications_outbox').all()).toEqual([{ id: 'original-id', attempts: 7 }]);
  db.prepare(`UPDATE ${notificationOutboxTable} SET status = 'delivered', unresolved_attempt = NULL`).run();
  expect(store.purgeTerminal({ before: 86_400_000, dryRun: true })).toBe(0);
  expect(store.purgeTerminal({ before: 86_400_000 })).toBe(0);
  expect(store.find({ channel: 'desktop', id: event.id })).toEqual(normalizedEvent);
});

test('honors existing ledger pins and copies deliveries from a recreated legacy table', async () => {
  using db = new DatabaseSync(':memory:');
  const kernel = setupKernel(db);
  const required = { kernel, ledgerTable: 'notification_migrations' };
  const standard = createNotificationMigrations({ executeDdl, sourceChecksum });
  // Install the schema left by the earlier runtime, with independently pinned ledger entries.
  const prior = await migrate({ ...required, steps: standard.slice(0, -1) });
  expect(prior.applied).toEqual(['0001_inbox', '0002_fenced_outbox', '0003_fenced_uncertainty', '0004_retry_attempts']);
  db.exec(`
    UPDATE notification_migrations
      SET checksum = 'b2b345544664b3b1b7f00b17bccf2b16b110cd32660af8939745adb7afd3fa98'
      WHERE id = '0001_inbox';
    UPDATE notification_migrations SET id = '0004_legacy_deliveries',
      checksum = '73f6f7bd426710c1935008ecf9b4e4b6a6fed556173645c12b1fd75aea2ff363'
      WHERE id = '0004_retry_attempts';
    ${legacyOutboxDdl}
  `);
  db.prepare('INSERT INTO notifications_events (id, event, at) VALUES (?, ?, ?)').run(event.id, JSON.stringify(event), event.at);
  db.prepare(`INSERT INTO ${notificationOutboxTable}
    (id, scope, idempotency_key, request_digest, event_json, status, attempts, claim_token, lease_expires_at, next_attempt_at)
    VALUES ('existing', 'desktop', ?, 'digest', ?, 'delivered', 2, '', '', '')`).run(event.id, JSON.stringify(event));
  db.prepare(`INSERT INTO notifications_outbox (id, event_id, channel, status, attempts, next_at)
    VALUES ('existing', ?, 'desktop', 'pending', 0, 0), ('new', ?, 'other', 'pending', 0, 4000)`).run(event.id, event.id);
  const headers = db.prepare('SELECT * FROM notification_migrations ORDER BY id');
  const recorded = headers.all();

  const steps = createNotificationMigrations({ executeDdl, sourceChecksum }, { history: 'legacy' });
  const options = { historyCheck: 'ordered-prefix' } as const;
  expect((await migrate({ ...required, steps }, options)).applied).toEqual(['0005_adopt_legacy_deliveries', '0006_delivery_event_index']);
  expect(headers.all().slice(0, 4)).toEqual(recorded);
  expect(db.prepare(`SELECT id, scope, status, attempts, claim_token, lease_expires_at, next_attempt_at
    FROM ${notificationOutboxTable} ORDER BY id`).all()).toEqual([
    { id: 'existing', scope: 'desktop', status: 'delivered', attempts: 2, claim_token: '', lease_expires_at: '', next_attempt_at: '' },
    { id: 'new', scope: 'other', status: 'pending', attempts: 0, claim_token: '',
      lease_expires_at: '1970-01-01T00:00:00.000Z', next_attempt_at: '1970-01-01T00:00:04.000Z' },
  ]);
});
