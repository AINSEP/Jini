import test from 'node:test';
import assert from 'node:assert/strict';
import { eventTiming, resolveTime } from '../lib/timing.mjs';
import { zone } from './calendar-harness.mjs';

test('floating dates and offset instants survive, wall clocks use the selected zone', () => {
  for (const value of ['2026-03-08', '2026-03-08T02:30:00-08:00'])
    assert.equal(resolveTime(value, zone), value);
  assert.equal(resolveTime('2026-07-15T09:00', zone), '2026-07-15T16:00:00.000Z');
  assert.equal(resolveTime('2026-07-15T09:00', 'Asia/Kolkata'), '2026-07-15T03:30:00.000Z');
  assert.throws(() => resolveTime('2026-03-08T02:30', zone), { code: 'TIME_GAP' });
  assert.throws(() => resolveTime('2026-11-01T01:30', zone), { code: 'TIME_AMBIGUOUS' });
});

test('default spans, duration-preserving moves and form switches', () => {
  const day = eventTiming({ start: '2026-02-28' });
  assert.deepEqual(day, { start: '2026-02-28', end: '2026-03-01', allDay: true });
  const timed = eventTiming({ start: '2026-03-07T01:30', timeZone: zone });
  assert.equal(timed.end, '2026-03-07T10:30:00.000Z');
  const moved = eventTiming({ start: '2026-03-08T01:30' }, timed);
  assert.equal(moved.timeZone, zone);
  assert.equal(moved.end, '2026-03-08T10:30:00.000Z');
  for (const [previous, start] of [
    [day, timed.start],
    [timed, day.start],
  ]) {
    assert.throws(() => eventTiming({ start }, previous), { code: 'INVALID_SPAN' });
  }
  assert.throws(() => eventTiming({ start: day.start, end: day.start }), { code: 'INVALID_SPAN' });
  assert.throws(() => eventTiming({ start: day.end, end: day.start }), { code: 'INVALID_SPAN' });
});
