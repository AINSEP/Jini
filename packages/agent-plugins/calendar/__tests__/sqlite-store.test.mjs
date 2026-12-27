import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { migrateCalendar } from '../lib/schema.mjs';
import { createSqliteCalendarCore, createSqliteCalendarStore } from '../lib/sqlite-store.mjs';
import { createCalendarStore } from '../lib/store.mjs';
import deleteEvent from '../tools/delete-event.mjs';
import listEvents from '../tools/list-events.mjs';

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
  assert.deepEqual(db.prepare('SELECT version FROM agent_plugin_calendar_migrations ORDER BY version').all().map(row => row.version), [1, 2]);
  assert.equal(db.prepare("PRAGMA table_list('agent_plugin_calendar_events')").get().strict, 1);
  assert.ok(db.prepare("PRAGMA index_list('agent_plugin_calendar_events')").all().some(row => row.name === 'agent_plugin_calendar_events_range'));
  db.exec('ROLLBACK');
  assert.equal(db.prepare("PRAGMA table_list('agent_plugin_calendar_events')").get(), undefined);
});

test('dates float, offsets compare as instants, and exclusive edges do not overlap', async t => {
  const db = database(t);
  const store = createSqliteCalendarStore({ workspaceId: 'A', db });
  await store.create({ event: day });
  const row = db.prepare('SELECT * FROM agent_plugin_calendar_events').get();
  assert.equal(row.all_day, 1);
  assert.equal(row.time_zone, null);
  assert.throws(() => db.exec('UPDATE agent_plugin_calendar_events SET all_day = 2'), /CHECK/);
  const timed = await store.create({ event: {
    title: 'Travel', allDay: false, start: '2026-03-08T17:15:00-07:00', end: '2026-03-08T17:30:00-07:00',
  } });
  assert.equal(db.prepare('SELECT all_day FROM agent_plugin_calendar_events WHERE id = ?').get(timed.id).all_day, 0);
  assert.deepEqual(await store.listByRange(range), [timed]);
  const local = await store.listByRange({ ...range, timeZone: 'America/Los_Angeles' });
  assert.deepEqual(local.map(event => event.title).sort(), ['Travel', 'Weekend']);
  assert.deepEqual(await store.listByRange({ ...range, start: '2026-03-09T00:30:00Z' }), []);
});

test('series persist as JSON, list once past the master end and refuse corrupt data', async t => {
  const db = database(t);
  const store = createSqliteCalendarStore({ workspaceId: 'A', db });
  const master = await store.create({ event: series });
  const row = db.prepare('SELECT * FROM agent_plugin_calendar_events').get();
  assert.deepEqual(JSON.parse(row.recurrence), series.recurrence);
  assert.deepEqual(JSON.parse(row.exceptions), series.exceptions);
  const reopened = createSqliteCalendarStore({ workspaceId: 'A', db });
  assert.deepEqual(await reopened.listByRange({ ...range, end: '2026-03-31T00:00:00Z' }), [master]);
  db.exec("UPDATE agent_plugin_calendar_events SET recurrence = '{'");
  await assert.rejects(reopened.get({ id: master.id }), { code: 'CORRUPT_EVENT' });
  await assert.rejects(reopened.update({ id: master.id, etag: master.etag, event: { title: 'x' } }), { code: 'CORRUPT_EVENT' });
  await assert.rejects(reopened.delete({ id: master.id, etag: master.etag }), { code: 'CORRUPT_EVENT' });
  assert.equal(db.prepare('SELECT recurrence FROM agent_plugin_calendar_events').get().recurrence, '{');
});

test('same-millisecond edits advance revisions and soft delete requires the current etag', async t => {
  const db = database(t);
  const store = createSqliteCalendarStore({ workspaceId: 'A', db, nowMs: () => Date.parse(range.start) });
  const { id, etag } = await store.create({ event: day });
  const one = await store.update({ id, etag, event: { title: 'Edited' } });
  const two = await store.update({ id, etag: one.etag, event: { notes: 'Details' } });
  assert.equal(one.updatedAt, two.updatedAt);
  assert.ok(Number(two.etag) > Number(one.etag) && Number(one.etag) > Number(etag));
  assert.equal(two.title, 'Edited');
  assert.deepEqual(await store.get({ id }), two);
  await assert.rejects(store.delete({ id, etag }), { code: 'CHANGED' });
  const tombstone = await store.delete({ id, etag: two.etag });
  assert.deepEqual(tombstone, { id, etag: '4', deletedAt: new Date(range.start).toISOString() });
  const stored = db.prepare('SELECT etag, deleted_at FROM agent_plugin_calendar_events WHERE id = ?').get(id);
  assert.equal(stored.etag, 4);
  assert.equal(stored.deleted_at, tombstone.deletedAt);
  assert.equal(await store.get({ id }), undefined);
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
  const { id, etag } = await createSqliteCalendarStore({ workspaceId: 'A', db }).create({ event: day });
  // The injected clock runs after reading the old master and before issuing UPDATE.
  const competing = createSqliteCalendarStore({
    db, workspaceId: 'A',
    nowMs() {
      db.prepare("UPDATE agent_plugin_calendar_events SET title = 'Winner', etag = etag + 1 WHERE id = ?").run(id);
      return Date.parse(range.start);
    },
  });
  await assert.rejects(competing.update({ id, etag, event: { title: 'Loser' } }), { code: 'CHANGED' });
  assert.equal((await competing.get({ id })).title, 'Winner');
});

test('one database isolates workspace reads and mutations even with identical ids', async t => {
  const db = database(t);
  const open = workspaceId => createSqliteCalendarStore({ db, workspaceId, newId: () => 'shared' });
  const a = open('A');
  const b = open('B');
  const master = await a.create({ event: series });
  const { id, etag } = master;
  const window = { ...range, start: '2026-03-07T00:00:00Z' };
  assert.deepEqual(await a.listByRange(window), [master]);
  assert.deepEqual(await b.listByRange(window), []);
  assert.equal(await b.get({ id }), undefined);
  await assert.rejects(b.update({ id, etag, event: { title: 'Other' } }), { code: 'NOT_FOUND' });
  await assert.rejects(b.delete({ id, etag }), { code: 'NOT_FOUND' });
  await b.create({ event: day });
  const edited = await b.update({ id, etag, event: { title: 'Other' } });
  assert.deepEqual(await b.listByRange(window), [edited]);
  await b.delete({ id, etag: edited.etag });
  assert.deepEqual(await a.get({ id }), master);
});

test('migration leaves host tables intact and indexes the workspace first', t => {
  const db = database(t);
  db.exec("CREATE TABLE calendar_events (host TEXT); INSERT INTO calendar_events VALUES ('kept')");
  migrateCalendar({ db });
  assert.equal(db.prepare('SELECT host FROM calendar_events').get().host, 'kept');
  const index = db.prepare("PRAGMA index_info('agent_plugin_calendar_events_range')").all();
  assert.deepEqual(index.map(column => column.name), ['workspace_id', 'all_day', 'start', 'end']);
});

test('SQLite requires an explicit nonblank workspace before migration', t => {
  const db = database(t);
  for (const workspaceId of [undefined, '', '  ', 1]) {
    assert.throws(() => createSqliteCalendarStore({ db, workspaceId }), {
      name: 'CalendarRefusal', code: 'INVALID_WORKSPACE_ID',
      message: 'Calendar SQLite storage requires a non-empty workspaceId.',
    });
  }
  assert.equal(db.prepare('SELECT count(*) AS n FROM sqlite_schema').get().n, 0);
});

test('SQLite changes one exception at the expected revision and persists the rest', async t => {
  const db = database(t);
  const open = () => createSqliteCalendarStore({ db, workspaceId: 'A' });
  const store = open();
  const { id, etag } = await store.create({ event: series });
  const originalStart = '2026-03-21';
  const exception = { kind: 'moved', originalStart, start: '2026-03-22', end: '2026-03-24', allDay: true, title: 'Trip' };
  const saved = await store.addException({ id, etag, exception });
  assert.deepEqual((await open().get({ id })).exceptions, [...series.exceptions, exception]);
  await assert.rejects(store.removeException({ id, etag, originalStart }), { code: 'CHANGED' });
  const restored = await store.removeException({ id, etag: saved.etag, originalStart });
  assert.deepEqual(restored.exceptions, series.exceptions);
});

test('all-day dates and their zone survive a SQLite round trip', async t => {
  const db = database(t);
  const open = () => createSqliteCalendarStore({ db, workspaceId: 'A' });
  const event = { ...day, timeZone: 'Asia/Tokyo' };
  const saved = await open().create({ event });
  assert.equal(db.prepare('SELECT time_zone FROM agent_plugin_calendar_events').get().time_zone, event.timeZone);
  assert.deepEqual(await open().get({ id: saved.id }), { ...saved, ...event });
});

test('migrates a version-one database and restores only the matching workspace tombstone', async t => {
  const db = database(t);
  const open = workspaceId => createSqliteCalendarStore({ workspaceId, db, nowMs: () => Date.parse(range.start) });
  const original = await open('A').create({ event: series });
  // Reconstruct the previous schema with an existing event and no tombstone column.
  db.exec('ALTER TABLE agent_plugin_calendar_events DROP COLUMN deleted_at; DELETE FROM agent_plugin_calendar_migrations WHERE version = 2');
  const store = open('A');
  assert.deepEqual(await store.get({ id: original.id }), original);
  const tombstone = await store.delete({ id: original.id, etag: original.etag });
  assert.equal(await open('A').get({ id: original.id }), undefined);
  assert.deepEqual(await open('A').listByRange(range), []);
  await assert.rejects(open('B').restore(tombstone), { code: 'NOT_FOUND' });
  await assert.rejects(store.restore({ ...tombstone, etag: original.etag }), { code: 'CHANGED' });
  assert.deepEqual(await store.restore(tombstone), { ...original, etag: '3' });
  await assert.rejects(store.restore(tombstone), { code: 'NOT_FOUND' });
});

test('SQLite restore publishes the restored event as a change', async t => {
  const changes = [];
  const store = createSqliteCalendarStore({ db: database(t), workspaceId: 'A', publish: change => changes.push(change) });
  const { id, etag } = await store.create({ event: day });
  const tombstone = await store.delete({ id, etag });
  changes.length = 0;
  const restored = await store.restore(tombstone);
  assert.deepEqual(changes, [{ type: 'calendar.event.changed', id, event: restored }]);
});

test('a list leaves out an unreadable event, returns the rest and names it', async t => {
  const db = database(t);
  const reports = [];
  let count = 0;
  const store = createSqliteCalendarStore({ db, workspaceId: 'A', newId: () => `e${++count}`, report: error => reports.push(error.message) });
  const broken = await store.create({ event: series });
  const sound = await store.create({ event: day });
  db.exec(`UPDATE agent_plugin_calendar_events SET recurrence = '{' WHERE id = '${broken.id}'`);
  const tool = listEvents.withWorkspace({ store, timeZone: 'UTC' });
  const window = { ...range, start: '2026-03-07T00:00:00Z' };
  assert.deepEqual(await tool.invoke({ input: { range: window } }), { events: [sound], skipped: [broken.id] });
  assert.deepEqual(reports, ['Calendar event "e1" could not be read and was left out of the list.']);
});

const at = '2026-01-02T03:04:05Z';
for (const [kind, open] of [
  ['memory', (t, options) => createCalendarStore(options)],
  ['SQLite', (t, options) => createSqliteCalendarStore({ db: database(t), workspaceId: 'A', ...options })],
]) {
  test(`${kind} import keeps ids and revisions, can run again and never overwrites`, async t => {
    const changes = [];
    const store = open(t, { publish: change => changes.push(change) });
    const live = { ...day, id: 'live', etag: '7', updatedAt: at };
    const gone = { ...live, id: 'gone', deletedAt: at };
    const events = [live, { ...live, id: 'bad', etag: 'x' }, gone];
    const first = await store.importEvents({ events });
    assert.deepEqual([first.imported, first.skipped, first.refused], [2, 0, 1]);
    assert.deepEqual([first.reasons[0].id, first.reasons[0].code], ['bad', 'INVALID_INPUT']);
    const again = await store.importEvents({ events: [live, gone, { ...live, etag: '8', title: 'Other' }] });
    assert.deepEqual([again.imported, again.skipped, again.refused], [0, 2, 1]);
    assert.equal(again.reasons[0].code, 'CHANGED');
    assert.deepEqual(await store.get({ id: 'live' }), { ...live, createdAt: at });
    assert.equal(await store.get({ id: 'gone' }), undefined);
    assert.deepEqual(changes, []);
    assert.equal((await store.restore({ id: 'gone', etag: '7' })).etag, '8');
  });

  test(`${kind} delete returns the restore token and purge removes only a deleted event`, async t => {
    const changes = [];
    const store = open(t, { nowMs: () => Date.parse(at), publish: change => changes.push(change) });
    const { id, etag, title, start } = await store.create({ event: day });
    await assert.rejects(store.purge({ id, etag }), { code: 'NOT_FOUND' });
    const tool = deleteEvent.withWorkspace({ store });
    const result = await tool.invoke({ input: { eventId: id, etag, currentTitle: title, currentStart: start } });
    assert.deepEqual(result, { deleted: true, etag: '2', deletedAt: '2026-01-02T03:04:05.000Z' });
    assert.deepEqual(changes.at(-1), { type: 'calendar.event.deleted', id, etag: '2' });
    await assert.rejects(store.purge({ id, etag }), { code: 'CHANGED' });
    assert.deepEqual(await store.purge({ id, etag: '2' }), { id });
    await assert.rejects(store.restore({ id, etag: '2' }), { code: 'NOT_FOUND' });
  });
}

test('the synchronous core refuses at the call and follows the host transaction', async t => {
  const db = database(t);
  const changes = [];
  const store = createSqliteCalendarStore({ workspaceId: 'A', db, publish: change => { changes.push(change.type); } });
  const core = createSqliteCalendarCore({ workspaceId: 'A', db });
  const saved = await store.create({ event: day });
  const input = { id: saved.id, etag: saved.etag };

  assert.throws(() => core.remove({ id: saved.id, etag: '9' }), { code: 'CHANGED' });
  assert.throws(() => core.restore(input), { code: 'NOT_FOUND' });
  assert.throws(() => core.purge(input), { code: 'NOT_FOUND' });

  db.exec('BEGIN');
  const removed = core.remove(input);
  assert.equal(core.get({ id: saved.id }), undefined);
  assert.equal(core.tombstone({ id: saved.id }).etag, removed.etag);
  db.exec('ROLLBACK');
  assert.deepEqual(core.get({ id: saved.id }), saved);
  assert.equal(core.tombstone({ id: saved.id }), undefined);
  assert.deepEqual(changes, ['calendar.event.changed'], 'the core published nothing');

  await store.delete(input);
  assert.deepEqual(changes, ['calendar.event.changed', 'calendar.event.deleted']);
});
