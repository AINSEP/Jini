import test from 'node:test';
import assert from 'node:assert/strict';
import { eventTime, bounds, normalizeEvent, span, timeZone } from '../lib/schemas.mjs';
import { range, zone } from './calendar-harness.mjs';

const event = { title: ' Hello ', start: '2026-03-08' };
test('stored values need valid calendar dates or explicit offsets, and consistent spans', () => {
  for (const value of [event.start, range.start]) assert.equal(eventTime(value), value);
  for (const value of ['2026-02-29', '2026-03-08T09:00', '2026-03-08T24:00Z', '2026-03-08T09:00+30:00'])
    assert.throws(() => eventTime(value));
  assert.equal(span(range).end, range.end);
  assert.equal(span({ ...event, end: '2026-03-09' }).start, event.start);
  for (const end of [range.end, event.start, '2026-02-20']) assert.throws(() => span({ ...event, end }));
  for (const start of [event.start, range.end, '2026-03-11T00:00Z'])
    assert.throws(() => bounds({ ...range, start }));
  assert.equal(timeZone(zone), zone);
  assert.equal(timeZone('+02:00'), '+02:00');
  assert.equal(timeZone('-03:30'), '-03:30');
  for (const invalid of ['+24:00', '-03:60', '+2:00', '+02:00 note', 'GMT+02:00']) {
    assert.throws(() => timeZone(invalid), { code: 'INVALID_TIME_ZONE' });
  }
  assert.throws(() => timeZone('Earth/Somewhere'), { code: 'INVALID_TIME_ZONE' });
});

test('limits, closed shapes and prototype keys are enforced', () => {
  assert.equal(normalizeEvent(event).title, 'Hello');
  for (const [key, n] of [
    ['location', 1024],
    ['notes', 8192],
    ['title', 160],
  ]) {
    assert.equal(normalizeEvent({ ...event, [key]: 'a'.repeat(n) })[key].length, n);
    assert.throws(() => normalizeEvent({ ...event, [key]: 'a'.repeat(n + 1) }));
  }
  assert.throws(() => normalizeEvent({ ...event, title: ' ' }));
  for (const key of ['__proto__', 'constructor']) {
    const obj = JSON.parse(JSON.stringify({ ...event, [key]: { polluted: true } }));
    assert.throws(() => normalizeEvent(obj));
    assert.equal({}.polluted, undefined);
    assert.equal(normalizeEvent({ ...event, title: key }).title, key);
  }
});

test('all supported timings are accepted and extra recurrence keys are refused', () => {
  for (const timing of [
    { kind: 'once', at: range.start },
    { kind: 'cron', expression: '0 1 * * *' },
    { kind: 'hourly', minute: 3 },
    { kind: 'daily', time: '09:00' },
    { kind: 'weekdays', time: '09:00' },
    { kind: 'weekly', time: '09:00', weekday: 1 },
  ]) {
    const recurrence = { timing, timeZone: zone };
    assert.deepEqual(normalizeEvent({ ...event, recurrence }).recurrence, recurrence);
    assert.throws(() => normalizeEvent({ ...event, recurrence: { ...recurrence, extra: 1 } }));
    assert.throws(() => normalizeEvent({ ...event, recurrence: { ...recurrence, rrule: 'FREQ=DAILY' } }), {
      code: 'UNSUPPORTED_RECURRENCE',
    });
  }
});
