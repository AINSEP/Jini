import test from 'node:test';
import assert from 'node:assert/strict';
import { bounds, dayBounds, overlaps, todayRange } from '../lib/range.mjs';
import { range, zone } from './calendar-harness.mjs';

test('floating overlap follows local dates and excludes midnight at either edge', () => {
  const event = { start: '2026-03-08', end: '2026-03-09', allDay: true };
  assert.deepEqual(dayBounds(range), { start: event.start, end: event.end });
  const utc = { start: '2026-03-09T00:00Z', end: '2026-03-10T00:00Z' };
  assert.deepEqual(dayBounds(utc), { start: '2026-03-09', end: '2026-03-10' });
  assert.equal(overlaps(event, utc), false);
  assert.equal(overlaps(event, { ...utc, timeZone: zone }), true);
  assert.equal(overlaps({ ...event, start: event.end, end: '2026-03-10' }, range), false);
});

test('today covers exactly the short and long local days', () => {
  for (const [day, hours] of [
    ['2026-03-08', 23],
    ['2026-11-01', 25],
  ]) {
    const window = todayRange(Date.parse(day + 'T12:00Z'), zone);
    assert.equal(Date.parse(window.end) - Date.parse(window.start), hours * 3600000);
    assert.equal(dayBounds(window).start, day);
  }
});

test('timed spans and point events use half-open overlap', () => {
  const before = '2026-03-08T00:00Z',
    inside = '2026-03-08T22:00Z',
    after = '2026-03-10T00:00Z';
  for (const [start, end] of [[before, inside], [inside, after], [before, after], [range.start], [inside]]) {
    assert.equal(overlaps({ start, end }, range), true);
  }
  for (const [start, end] of [[before, range.start], [range.end, after], [range.end], [before]]) {
    assert.equal(overlaps({ start, end }, range), false);
  }
  assert.throws(() => bounds({ ...range, end: '2026-05-01T00:00Z' }), { code: 'INVALID_RANGE' });
});

test('a fully skipped local boundary refuses instead of rolling into the following day', () => {
  // Apia jumps from December 29 to 31. No instant can be on local December 30.
  const apia = 'Pacific/Apia';
  assert.throws(() => todayRange(Date.parse('2011-12-29T18:00Z'), apia), { code: 'TIME_GAP' });
  const after = todayRange(Date.parse('2011-12-30T18:00Z'), apia);
  assert.equal(after.start, '2011-12-30T10:00:00.000Z');
  assert.ok(Date.parse(after.start) < Date.parse(after.end));
});
