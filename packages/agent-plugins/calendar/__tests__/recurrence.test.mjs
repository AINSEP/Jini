import assert from 'node:assert/strict';
import test from 'node:test';
import {
  expandOccurrences, getOccurrence, validateRecurrence,
} from '../lib/recurrence.mjs';

import { compile, starts } from '../lib/recurrence-rule.mjs';
import { check } from '../lib/validate.mjs';
import { DAY } from '../lib/timing.mjs';

const MAX_DATE = 8_640_000_000_000_000;

// Exercise the production compiler and iterator directly without shipping scheduling shortcuts.
function cronExpressionForTiming(timing) {
  const { expression } = compile({ timing, timeZone: 'UTC' });
  check(expression !== undefined, invalid.code);
  return expression;
}

function nextOccurrence({ timing, timeZone: zone, after, signal }) {
  signal?.throwIfAborted();
  check(Number.isInteger(after) && after >= -MAX_DATE && after < MAX_DATE, invalid.code);
  const rule = compile({ timing, timeZone: zone }, true);
  // Leap days can be eight years apart at a non-leap century. Keep the
  // search finite even if a rule always falls into a local time gap.
  const high = rule.at ?? Math.min(MAX_DATE, after + 366 * 9 * DAY);
  const { value } = starts(rule, after + 1, high, false, signal).next();
  check(value !== undefined, invalid.code);
  return value;
}

const zone = 'America/Los_Angeles';
const daily = (time = '09:00') => ({ kind: 'daily', time });
const cron = expression => ({ kind: 'cron', expression });
const next = (timing, after, timeZone = zone) => nextOccurrence({ timing, after: Date.parse(after), timeZone });
const event = {
  title: 'Workshop', allDay: false, start: '2026-03-07T17:00:00Z', end: '2026-03-07T18:00:00Z',
  recurrence: { timing: daily(), timeZone: zone },
};
const range = { start: '2026-03-07T17:00:00Z', end: '2026-03-09T16:00:00Z', timeZone: zone };
const cancelled = { kind: 'cancelled', originalStart: event.start };
const moved = {
  kind: 'moved', originalStart: '2026-03-10T16:00:00Z',
  start: '2026-03-08T01:00:00Z', end: '2026-03-08T02:00:00Z',
};
const invalid = { code: 'INVALID_RECURRENCE' };
const unsupported = { code: 'UNSUPPORTED_RECURRENCE' };

test('timing presets map to five fields with Sunday zero', () => {
  assert.equal(cronExpressionForTiming(cron(' 0 8 * * 1-3 ')), '0 8 * * 1-3');
  assert.equal(cronExpressionForTiming({ kind: 'hourly', minute: 18 }), '18 * * * *');
  assert.equal(cronExpressionForTiming(daily()), '0 9 * * *');
  assert.equal(cronExpressionForTiming({ kind: 'weekdays', time: '13:05' }), '5 13 * * 1-5');
  assert.equal(cronExpressionForTiming({ kind: 'weekly', weekday: 0, time: '08:23' }), '23 8 * * 0');
  assert.throws(() => cronExpressionForTiming({ kind: 'once', at: event.start }));
  for (const value of ['24:00', '9:00', '09:60']) assert.throws(() => cronExpressionForTiming(daily(value)), invalid);
  assert.throws(() => cronExpressionForTiming({ kind: 'hourly', minute: 60 }), invalid);
  assert.throws(() => cronExpressionForTiming({ kind: 'weekly', time: '09:00', weekday: 7 }), invalid);
});

test('once accepts bounded future instants only and persists offset timestamps', () => {
  const once = at => nextOccurrence({ timing: { kind: 'once', at }, after: 0, timeZone: 'UTC' });
  assert.equal(once(event.start), Date.parse(event.start));
  assert.equal(once(1), 1);
  assert.equal(once(8_640_000_000_000_000), 8_640_000_000_000_000);
  for (const at of [0, -1, 1.5, 8_640_000_000_000_001, NaN, '2026-01-01']) assert.throws(() => once(at));
  assert.throws(() => next({ kind: 'once', at: event.start }, event.start), invalid);
  assert.throws(() => validateRecurrence({ timing: { kind: 'once', at: 1 }, timeZone: 'UTC' }), invalid);
  assert.throws(() => next(daily(), event.start, 'Invalid/Zone'));
});

test('cron rejects invalid fields and impossible dates before scanning', () => {
  for (const expr of ['* * * *', '* * * * * *', '60 * * * *', '* 24 * * *', '* * 0 * *',
    '* * * 13 *', '* * * * 8', '*/0 * * * *', '* * * * 4-1', '* */x * * *', '0 0 31 2 *']) {
    assert.throws(() => next(cron(expr), event.start), invalid);
    const broken = { ...event, recurrence: { timeZone: zone, timing: cron(expr) } };
    assert.throws(() => expandOccurrences({ event: broken, range }), invalid);
  }
});

test('cron evaluates sorted lists, steps, day alternatives and a leap-century gap', () => {
  assert.equal(next(cron('30,0-20/10 9 * * 7'), event.start), Date.parse('2026-03-08T16:00:00Z'));
  assert.equal(next(cron('30,0-20/10 9 * * *'), event.start), Date.parse('2026-03-07T17:10:00Z'));
  assert.equal(next(cron('0 9 10 * 0'), event.start), Date.parse('2026-03-08T16:00:00Z'));
  assert.equal(next(cron('0 0 29 2 *'), '2096-02-29T00:00:00Z', 'UTC'), Date.parse('2104-02-29T00:00:00Z'));
});

test('wall times survive both DST changes and weekly Sunday follows the new offset', () => {
  assert.equal(next(daily(), event.start), Date.parse('2026-03-08T16:00:00Z'));
  assert.equal(next(daily(), '2026-10-31T16:00:00Z'), Date.parse('2026-11-01T17:00:00Z'));
  assert.equal(next({ kind: 'weekly', time: '09:00', weekday: 0 }, '2026-10-25T16:00:00Z'),
    Date.parse('2026-11-01T17:00:00Z'));
});

test('spring gap is skipped and the later copy of a repeated minute is never returned', () => {
  assert.equal(next(daily('02:30'), '2026-03-07T10:30:00Z'), Date.parse('2026-03-09T09:30:00Z'));
  assert.equal(next(daily('01:30'), '2026-11-01T07:00:00Z'), Date.parse('2026-11-01T08:30:00Z'));
  assert.equal(next(daily('01:30'), '2026-11-01T08:30:00Z'), Date.parse('2026-11-02T09:30:00Z'));
});

test('the master bounds the first start, ranges are half open and timed durations survive DST', () => {
  const before = { ...range, start: '2026-03-04T00:00:00Z', end: event.start };
  assert.deepEqual(expandOccurrences({ event, range: before }), []);
  assert.deepEqual(expandOccurrences({ event, range }).map(e => [e.start, e.end]), [
    ['2026-03-07T17:00:00.000Z', '2026-03-07T18:00:00.000Z'],
    ['2026-03-08T16:00:00.000Z', '2026-03-08T17:00:00.000Z'],
  ]);
  const longer = { ...event, end: '2026-03-09T17:00:00Z' };
  assert.equal(expandOccurrences({ event: longer, range: { ...range, start: '2026-03-09T15:00:00Z' } }).length, 2);
});

test('floating dates remain exclusive and dense rules produce one event per local day', () => {
  const floating = {
    ...event, allDay: true, start: '2026-03-06', end: '2026-03-08', timeZone: 'Asia/Tokyo',
    recurrence: { timing: cron('* * * * *'), timeZone: 'Asia/Kolkata' },
  };
  const local = { ...range, end: '2026-03-09T07:00:00Z' };
  assert.deepEqual(expandOccurrences({ event: floating, range: local }).map(e => [e.start, e.end, e.timeZone]), [
    ['2026-03-06', '2026-03-08', 'Asia/Tokyo'],
    ['2026-03-07', '2026-03-09', 'Asia/Tokyo'],
    ['2026-03-08', '2026-03-10', 'Asia/Tokyo'],
  ]);
});

test('expansion respects occurrence and range caps and aborts', () => {
  const dense = { ...event, recurrence: { timing: cron('* * * * *'), timeZone: zone } };
  assert.deepEqual(expandOccurrences({ event: dense, range, maxOccurrences: 2 }).map(e => e.start),
    ['2026-03-07T17:00:00.000Z', '2026-03-07T17:01:00.000Z']);
  assert.throws(() => expandOccurrences({ event, range, maxOccurrences: 1.5 }), invalid);
  assert.throws(() => expandOccurrences({ event, range: { ...range, end: '2026-05-01T00:00:00Z' } }));
  assert.throws(() => expandOccurrences({ event, range, signal: AbortSignal.abort() }), { name: 'AbortError' });
});

test('a cancellation and a distant move are applied before truncation', () => {
  const master = { ...event, exceptions: [cancelled, moved] };
  const [first] = expandOccurrences({ event: master, range, maxOccurrences: 1 });
  assert.equal(first.start, moved.start);
  assert.equal(first.originalStart, new Date(moved.originalStart).toISOString());
  assert.deepEqual(getOccurrence({ event: master, originalStart: moved.originalStart }), first);
  assert.equal(getOccurrence({ event: master, originalStart: event.start }), undefined);
  assert.equal(getOccurrence({ event: master, originalStart: moved.start }), undefined);
  assert.deepEqual(expandOccurrences({ event: master, range }).map(e => e.start), [moved.start, '2026-03-08T16:00:00.000Z']);
});

test('a moved occurrence replaces its original even when moved out of range', () => {
  const master = { ...event, exceptions: [{ ...moved, originalStart: event.start }] };
  assert.deepEqual(expandOccurrences({ event: master, range }).map(e => e.start), [moved.start, '2026-03-08T16:00:00.000Z']);
  const later = { ...range, start: '2026-03-07T17:10:00Z', end: event.end };
  assert.deepEqual(expandOccurrences({ event: master, range: later }), []);
  const duplicate = { ...event, exceptions: [cancelled, { ...moved, originalStart: '2026-03-07T09:00:00-08:00' }] };
  assert.throws(() => expandOccurrences({ event: duplicate, range }), invalid);
});

test('rrule never produces a partial calendar', () => {
  const rrule = 'FREQ=DAILY';
  assert.throws(() => expandOccurrences({ event: { ...event, rrule }, range }), unsupported);
  assert.throws(() => expandOccurrences({ event: { ...event, recurrence: { ...event.recurrence, rrule } }, range }), unsupported);
  assert.throws(() => next({ ...daily(), rrule }, event.start), unsupported);
});

test('the shipped recurrence API excludes test-only scheduling helpers', async () => {
  const api = await import('../lib/recurrence.mjs');
  assert.equal(Object.hasOwn(api, 'nextOccurrence'), false);
  assert.equal(Object.hasOwn(api, 'cronExpressionForTiming'), false);
});

test('timed and all-day occurrences inherit the series zone and omit exception metadata', () => {
  const master = { ...event, timeZone: zone };
  const originalStart = event.start;
  assert.deepEqual(getOccurrence({ event: master, originalStart }), {
    ...master, originalStart: '2026-03-07T17:00:00.000Z',
    start: '2026-03-07T17:00:00.000Z', end: '2026-03-07T18:00:00.000Z',
  });
  const change = { kind: 'moved', originalStart, allDay: true, start: '2026-03-08', end: '2026-03-09' };
  const exceptions = [change];
  assert.deepEqual(getOccurrence({ event: { ...master, exceptions }, originalStart }), {
    ...master, exceptions, allDay: true, start: change.start, end: change.end,
    originalStart: '2026-03-07T17:00:00.000Z',
  });
});
