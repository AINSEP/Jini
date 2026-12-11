import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { migrateCalendar } from '../lib/schema.mjs';
import { createSqliteCalendarStore } from '../lib/sqlite-store.mjs';

function database(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  return db;
}

const day = { title: 'Weekend', allDay: true, start: '2026-03-07', end: '2026-03-09' };
const range = { start: '2026-03-09T00:00:00Z', end: '2026-03-09T01:00:00Z', timeZone: 'UTC' };
const series = {
  ...day,
  recurrence: { timing: { kind: 'weekly', weekday: 6, time: '00:00' }, timeZone: 'UTC' },
  exceptions: [{ kind: 'cancelled', originalStart: '2026-03-14' }],
};

test('migration is idempotent, STRICT, indexed and compatible with a host transaction', t => {
  const db = database(t);
  db.exec('BEGIN');
  migrateCalendar({ db });
  const version = db.prepare('PRAGMA schema_version').get();
  migrateCalendar({ db });
  assert.deepEqual(db.prepare('PRAGMA schema_version').get(), version);
  assert.equal(db.prepare('SELECT count(*) AS n FROM calendar_migrations').get().n, 1);
  assert.equal(db.prepare("PRAGMA table_list('calendar_events')").get().strict, 1);
  assert.ok(db.prepare("PRAGMA index_list('calendar_events')").all().some(row => row.name === 'calendar_events_range'));
  db.exec('ROLLBACK');
  assert.equal(db.prepare("PRAGMA table_list('calendar_events')").get(), undefined);
});

test('dates float, offsets compare as instants, and exclusive edges do not overlap', async t => {
  const db = database(t);
  const store = createSqliteCalendarStore({ db });
  await store.create({ event: day });
  const row = db.prepare('SELECT * FROM calendar_events').get();
  assert.equal(row.all_day, 1);
  assert.equal(row.time_zone, null);
  assert.throws(() => db.exec('UPDATE calendar_events SET all_day = 2'), /CHECK/);
  const timed = await store.create({ event: {
    title: 'Travel', allDay: false, start: '2026-03-08T17:15:00-07:00', end: '2026-03-08T17:30:00-07:00',
  } });
  assert.equal(db.prepare('SELECT all_day FROM calendar_events WHERE id = ?').get(timed.id).all_day, 0);
  assert.deepEqual(await store.listByRange(range), [timed]);
  const local = await store.listByRange({ ...range, timeZone: 'America/Los_Angeles' });
  assert.deepEqual(local.map(event => event.title).sort(), ['Travel', 'Weekend']);
  assert.deepEqual(await store.listByRange({ ...range, start: '2026-03-09T00:30:00Z' }), []);
});

test('series persist as JSON, list once past the master end and refuse corrupt data', async t => {
  const db = database(t);
  const store = createSqliteCalendarStore({ db });
  const master = await store.create({ event: series });
  const row = db.prepare('SELECT * FROM calendar_events').get();
  assert.deepEqual(JSON.parse(row.recurrence), series.recurrence);
  assert.deepEqual(JSON.parse(row.exceptions), series.exceptions);
  const reopened = createSqliteCalendarStore({ db });
  assert.deepEqual(await reopened.listByRange({ ...range, end: '2026-03-31T00:00:00Z' }), [master]);
  db.exec("UPDATE calendar_events SET recurrence = '{'");
  await assert.rejects(reopened.get({ id: master.id }), { code: 'CORRUPT_EVENT' });
  await assert.rejects(reopened.listByRange(range), { code: 'CORRUPT_EVENT' });
});

test('same-millisecond edits advance revisions and hard delete requires the current etag', async t => {
  const db = database(t);
  const store = createSqliteCalendarStore({ db, nowMs: () => Date.parse(range.start) });
  const { id, etag } = await store.create({ event: day });
  const one = await store.update({ id, etag, event: { title: 'Edited' } });
  const two = await store.update({ id, etag: one.etag, event: { notes: 'Details' } });
  assert.equal(one.updatedAt, two.updatedAt);
  assert.ok(Number(two.etag) > Number(one.etag) && Number(one.etag) > Number(etag));
  assert.equal(two.title, 'Edited');
  assert.deepEqual(await store.get({ id }), two);
  await assert.rejects(store.delete({ id, etag }), { code: 'CHANGED' });
  await store.delete({ id, etag: two.etag });
  assert.equal(db.prepare('SELECT count(*) AS n FROM calendar_events').get().n, 0);
  await assert.rejects(store.delete({ id, etag: two.etag }), { code: 'NOT_FOUND' });
});

test('the in-memory entry imports without loading a database driver', () => {
  const url = new URL('../lib/store.mjs', import.meta.url);
  const probe = spawnSync(process.execPath, ['--input-type=module', '--eval', `
    import { registerHooks } from 'node:module';
    registerHooks({ resolve(name, context, next) {
      if (name === 'node:sqlite' || name.endsWith('/sqlite-store.mjs')) throw Error('SQLite loaded');
      return next(name, context);
    } });
    (await import('${url.href}')).createCalendarStore();
  `], { encoding: 'utf8' });
  assert.equal(probe.status, 0, probe.stderr);
});

test('a competing database writer between read and update cannot be overwritten', async t => {
  const db = database(t);
  const { id, etag } = await createSqliteCalendarStore({ db }).create({ event: day });
  // The injected clock runs after reading the old master and before issuing UPDATE.
  const competing = createSqliteCalendarStore({
    db,
    nowMs() {
      db.prepare("UPDATE calendar_events SET title = 'Winner', etag = etag + 1 WHERE id = ?").run(id);
      return Date.parse(range.start);
    },
  });
  await assert.rejects(competing.update({ id, etag, event: { title: 'Loser' } }), { code: 'CHANGED' });
  assert.equal((await competing.get({ id })).title, 'Winner');
});
