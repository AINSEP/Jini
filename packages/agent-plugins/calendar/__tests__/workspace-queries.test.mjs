import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createSqliteCalendarStore } from '../lib/sqlite-store.mjs';
import { createCalendarStore } from '../lib/store.mjs';

const timeZone = 'America/New_York';
const range = { start: '2026-03-07T14:00:00Z', end: '2026-03-09T15:00:00Z', timeZone };
const daily = {
  title: 'Daily', start: range.start, end: '2026-03-07T15:00:00Z',
  recurrence: { timing: { kind: 'daily', time: '09:00' }, timeZone },
};

for (const kind of ['memory', 'sqlite']) {
  test(`${kind} store lists local dates and derives availability across spring forward`, async t => {
    const db = new DatabaseSync(':memory:');
    t.after(() => db.close());
    const store = kind === 'memory' ? createCalendarStore() : createSqliteCalendarStore({ db, workspaceId: 'one' });
    await store.create({ event: daily });
    const { events, complete } = await store.listOccurrences(range);
    assert.equal(complete, true);
    assert.deepEqual(events.map(row => row.start), [
      '2026-03-07T14:00:00.000Z', '2026-03-08T13:00:00.000Z', '2026-03-09T13:00:00.000Z',
    ]);
    const availability = await store.freeBusy(range);
    assert.deepEqual(availability.busy, events.map(({ start, end }) => ({ start, end })));
    const result = await store.findTime({ ...range, durationMinutes: 22 * 60 });
    assert.deepEqual(result.slots, [{ start: events[0].end, end: events[1].start },
      { start: events[1].end, end: '2026-03-09T12:00:00.000Z' }]);
  });
}

test('a floating holiday spans the entire 25-hour day and the folded time occurs once', async () => {
  const store = createCalendarStore();
  const window = { start: '2026-11-01T04:00:00Z', end: '2026-11-02T05:00:00Z', timeZone };
  await store.create({ event: { ...daily, recurrence: { timing: { kind: 'daily', time: '01:30' }, timeZone } } });
  await store.create({ event: { title: 'Holiday', start: '2026-11-01', end: '2026-11-02', allDay: true } });
  const { events } = await store.listOccurrences(window);
  assert.deepEqual(events.map(row => row.start), ['2026-11-01', '2026-11-01T05:30:00.000Z']);
  assert.deepEqual((await store.freeBusy(window)).free, []);
  assert.deepEqual((await store.findTime({ ...window, durationMinutes: 1 })).slots, []);
});

test('a truncated series never produces unverified openings', async () => {
  const store = createCalendarStore();
  const timing = { kind: 'cron', expression: '* * * * *' };
  await store.create({ event: { ...daily, recurrence: { timing, timeZone: 'UTC' } } });
  const { events, complete } = await store.listOccurrences(range);
  assert.equal(events.length, 1000);
  assert.equal(complete, false);
  assert.deepEqual((await store.freeBusy(range)).free, []);
  assert.deepEqual((await store.findTime({ ...range, durationMinutes: 15 })).slots, []);
});

test('a daily event at a missing wall time skips the spring gap', async () => {
  const store = createCalendarStore();
  const timing = { kind: 'daily', time: '02:30' };
  await store.create({ event: { ...daily, recurrence: { timing, timeZone } } });
  const { events } = await store.listOccurrences(range);
  assert.deepEqual(events.map(event => event.start), ['2026-03-09T06:30:00.000Z']);
});
