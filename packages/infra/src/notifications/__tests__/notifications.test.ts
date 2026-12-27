import { DatabaseSync, backup, type SQLInputValue } from 'node:sqlite';
import { sqliteKernel, withSyncSqliteTransaction } from '@jini-ai/db/kernel/sqlite';
import { withOwnedKernelTransaction } from '@jini-ai/db/kernel';
import { executeDdl, migrate, sourceChecksum } from '@jini-ai/db/migrate';
import { createNodeOutboxScheduler } from '../../events/outbox/index.js';
import { createSqlFencedOutbox } from '../../events/outbox/sql/index.js';
import { expect, test } from 'vitest';
import { createDesktopNotifications, createNotificationMigrations,
  createSqliteNotificationStore, notificationOutboxTable, type NotificationChannel } from '../index.js';

const event = { id: 'event', name: 'notice', title: 'Ready', body: 'The report is ready.', severity: 'high', at: 10 } satisfies import("../index.js").NotificationEvent;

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
