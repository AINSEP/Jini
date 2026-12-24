import assert from 'node:assert/strict';
import test from 'node:test';
import { createCalendarStore } from '../lib/store.mjs';

const day = { title: 'Retreat', start: '2026-03-08', end: '2026-03-10', allDay: true };
const range = { start: '2026-03-10T00:00:00Z', end: '2026-03-10T01:00:00Z', timeZone: 'UTC' };

test('create stamps a master, and missing or stale writes cannot replace or remove it', async () => {
  const store = createCalendarStore({ nowMs: () => Date.parse(range.start), newId: () => 'one' });
  assert.equal(await store.get({ id: 'one' }), undefined);
  const master = await store.create({ event: day });
  assert.deepEqual(master, {
    ...day, id: 'one', etag: '1', createdAt: '2026-03-10T00:00:00.000Z', updatedAt: '2026-03-10T00:00:00.000Z',
  });
  for (const method of ['update', 'delete']) {
    const change = { id: 'one', etag: 'stale', event: { title: 'Edit' } };
    await assert.rejects(store[method](change), { code: 'CHANGED' });
    await assert.rejects(store[method]({ ...change, id: 'absent' }), { code: 'NOT_FOUND' });
  }
  assert.deepEqual(await store.get({ id: master.id }), master);
  await store.delete({ id: master.id, etag: master.etag });
  assert.equal(await store.get({ id: 'one' }), undefined);
  assert.deepEqual(await store.listByRange({ ...range, timeZone: 'America/Los_Angeles' }), []);
});

test('null in an update removes the zone, place or notes without moving the event', async () => {
  const store = createCalendarStore();
  const start = '2026-03-10T09:00:00.000Z';
  const end = '2026-03-10T10:00:00.000Z';
  const saved = { title: 'Talk', start, end, allDay: false, timeZone: 'America/Chicago', location: 'Hall', notes: 'Bring slides' };
  let event = await store.create({ event: saved });
  for (const key of ['timeZone', 'location', 'notes']) {
    const { id, etag } = event;
    await assert.rejects(store.update({ id, etag, event: { [key]: undefined } }), { code: 'INVALID_INPUT' });
    event = await store.update({ id, etag, event: { [key]: null } });
    assert.equal(Object.hasOwn(event, key), false, key);
    assert.deepEqual([event.start, event.end], [start, end]);
    await assert.rejects(store.create({ event: { ...saved, [key]: null } }));
  }
  assert.deepEqual(await store.get({ id: event.id }), event);
});

test('only one concurrent edit wins with a given revision', async () => {
  const store = createCalendarStore();
  const { id, etag } = await store.create({ event: day });
  const results = await Promise.allSettled(['A', 'B'].map(title => store.update({ id, etag, event: { title } })));
  assert.deepEqual(results.map(result => result.status).sort(), ['fulfilled', 'rejected']);
  assert.equal(results.find(result => result.status === 'rejected').reason.code, 'CHANGED');
  const winner = results.find(result => result.status === 'fulfilled').value;
  assert.notEqual(winner.etag, etag);
  assert.deepEqual(await store.get({ id }), winner);
});

test('only floating dates depend on query zone, timed events cross either edge', async () => {
  const store = createCalendarStore();
  await store.create({ event: day });
  for (const [title, start, end] of [
    ['left', '2026-03-09T23:15:00Z', '2026-03-10T00:15:00Z'],
    ['right', '2026-03-10T00:30:00Z', '2026-03-10T01:30:00Z'],
    ['after', '2026-03-10T01:00:00Z', '2026-03-10T02:00:00Z'],
  ]) await store.create({ event: { title, start, end, allDay: false } });
  const titles = async timeZone => (await store.listByRange({ ...range, timeZone })).map(row => row.title).sort();
  assert.deepEqual(await titles('UTC'), ['left', 'right']);
  assert.deepEqual(await titles('America/Los_Angeles'), ['Retreat', 'left', 'right']);
});

test('series and nested exceptions round-trip without expansion or shared references', async () => {
  const store = createCalendarStore();
  const event = {
    ...day,
    recurrence: { timing: { kind: 'daily', time: '00:00' }, timeZone: 'UTC' },
    exceptions: [{ kind: 'cancelled', originalStart: '2026-03-11' }],
  };
  const master = await store.create({ event });
  const expected = structuredClone(master);
  master.exceptions[0].originalStart = '2026-03-13';
  event.recurrence.timing.time = '12:00';
  const read = await store.get({ id: master.id });
  assert.deepEqual(read, expected);
  read.exceptions.pop();
  const listed = await store.listByRange({ ...range, end: '2026-03-18T00:00:00Z' });
  assert.deepEqual(listed, [expected]);
  listed[0].title = 'Mutated';
  assert.deepEqual(await store.get({ id: master.id }), expected);
});

test('aborted operations refuse before writing or reading', async () => {
  const store = createCalendarStore();
  const signal = AbortSignal.abort();
  const master = await store.create({ event: day });
  const target = { signal, id: master.id, etag: master.etag };
  for (const call of [
    store.create({ signal, event: day }), store.get(target), store.listByRange({ ...range, signal }),
    store.update({ ...target, event: { title: 'Aborted' } }), store.delete(target),
  ]) await assert.rejects(call, { name: 'AbortError' });
  assert.deepEqual(await store.listByRange({ ...range, timeZone: 'America/Los_Angeles' }), [master]);
});

test('create publishes a change, and a failing subscriber does not fail the save', async () => {
  const changes = [];
  const failures = [];
  const store = createCalendarStore({
    publish(change) { changes.push(change); throw new Error('subscriber'); },
    report: error => failures.push(error.message),
  });
  const created = await store.create({ event: day });
  assert.deepEqual(changes, [{ type: 'calendar.event.changed', id: created.id, event: created }]);
  assert.deepEqual(failures, ['subscriber']);
  assert.deepEqual(await store.get({ id: created.id }), created);
});
