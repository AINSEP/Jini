import { bounds, dayBounds, overlaps } from './range.mjs';
import { DAY, localTime, wallCandidates } from './timing.mjs';
import { check, eventTime, keys, timeZone } from './validate.mjs';

const MAX_DATE = 8_640_000_000_000_000;
const invalid = 'INVALID_RECURRENCE';

function shape(value, allowed) {
  check(!Object.hasOwn(value ?? {}, 'rrule') && value?.kind !== 'rrule', 'UNSUPPORTED_RECURRENCE');
  keys(value, allowed);
}

function interval(part, min, max) {
  const match = /^(\*|\d{1,2})(?:-(\d{1,2}))?(?:\/(\d{1,2}))?$/.exec(part);
  check(match, invalid);
  const [, first, last, step] = match;
  const start = first === '*' ? min : Number(first);
  check(!(first === '*' && last), invalid);
  const defaultEnd = first === '*' || step ? max : start;
  return { start, end: Number(last ?? defaultEnd), stride: Number(step ?? 1) };
}

function field(text, min, max) {
  const values = new Set();
  for (const part of text.split(',')) {
    const { start, end, stride } = interval(part, min, max);
    check(min <= start && start <= end && end <= max && stride > 0, invalid);
    for (let n = start; n <= end; n += stride) values.add(n);
  }
  return [...values].sort((a, b) => a - b);
}

function parseCron(expression) {
  check(typeof expression === 'string' && expression.length <= 1024, invalid);
  const parts = expression.trim().split(/\s+/);
  check(parts.length === 5, invalid);
  const [minute, hour, dom, month, dow] = parts;
  const minutes = field(minute, 0, 59);
  const hours = field(hour, 0, 23);
  const days = field(dom, 1, 31);
  const months = field(month, 1, 12);
  const weekdays = field(dow, 0, 7).map(n => n % 7);
  // February 29 is possible, but February 30 must fail even for a short query.
  if (dow === '*') {
    check(months.some(m => days[0] <= new Date(Date.UTC(2000, m, 0)).getUTCDate()), invalid);
  }
  function matches(date) {
    if (!months.includes(date.getUTCMonth() + 1)) return false;
    const byDate = days.includes(date.getUTCDate());
    const byWeekday = weekdays.includes(date.getUTCDay());
    // Conventional cron ORs two restricted day fields.
    return dom.startsWith('*') || dow.startsWith('*') ? byDate && byWeekday : byDate || byWeekday;
  }
  const offsets = hours.flatMap(hour => minutes.map(minute => (hour * 60 + minute) * 60_000));
  return { offsets, matches };
}

function clockExpression(timing) {
  const weekly = timing.kind === 'weekly';
  shape(timing, weekly ? ['kind', 'time', 'weekday'] : ['kind', 'time']);
  check(typeof timing.time === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(timing.time), invalid);
  const [hour, minute] = timing.time.split(':').map(Number);
  if (weekly) check(Number.isInteger(timing.weekday) && timing.weekday >= 0 && timing.weekday <= 6, invalid);
  const weekday = weekly ? timing.weekday : timing.kind === 'weekdays' ? '1-5' : '*';
  return `${minute} ${hour} * * ${weekday}`;
}

function expressionFor(timing) {
  switch (timing?.kind) {
    case 'cron':
      shape(timing, ['kind', 'expression']);
      check(typeof timing.expression === 'string', invalid);
      return timing.expression.trim();
    case 'hourly':
      shape(timing, ['kind', 'minute']);
      check(Number.isInteger(timing.minute) && timing.minute >= 0 && timing.minute <= 59, invalid);
      return `${timing.minute} * * * *`;
    case 'daily':
    case 'weekdays':
    case 'weekly':
      return clockExpression(timing);
    default:
      shape(timing, ['kind']);
      check(false, invalid);
  }
}

export function cronExpressionForTiming(timing) {
  const expression = expressionFor(timing);
  parseCron(expression);
  return expression;
}

function compile(recurrence, allowEpoch = false) {
  shape(recurrence, ['timing', 'timeZone']);
  const { timing, timeZone: zone } = recurrence;
  timeZone(zone);
  if (timing?.kind !== 'once') return { zone, ...parseCron(expressionFor(timing)) };
  shape(timing, ['kind', 'at']);
  let at = timing.at;
  if (typeof at === 'string') {
    eventTime(at);
    check(at.length > 10, invalid);
    at = Date.parse(at);
  } else check(allowEpoch, invalid);
  check(Number.isInteger(at) && at > 0 && at <= MAX_DATE, invalid);
  return { zone, at };
}

export function validateRecurrence(recurrence) {
  compile(recurrence);
  return recurrence;
}

function dateOnly(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

function* onDay(rule, day, first, floating) {
  for (const offset of rule.offsets) {
    const counter = day + offset;
    if (counter < first) continue;
    // An empty result skips a gap. In a fold only the earlier instant counts.
    const [instant] = wallCandidates(new Date(counter).toISOString().slice(0, -1), rule.zone);
    if (instant === undefined) continue;
    yield floating ? day : instant;
    if (floating) return;
  }
}

// UTC here is just a calendar counter. Advancing a zoned instant by 24 hours
// would change its clock reading across transitions. Floating events yield one
// date even when the cron rule matches more than once on that date.
function* candidates(rule, low, high, floating, signal) {
  const { zone, at } = rule;
  const wall = ms => Date.parse(localTime(ms, zone) + 'Z');
  if (at !== undefined) {
    yield floating ? Math.floor(wall(at) / DAY) * DAY : at;
    return;
  }
  const first = floating ? low : wall(low);
  const last = floating ? high : wall(high);
  for (let day = Math.floor(first / DAY) * DAY; day <= last; day += DAY) {
    signal?.throwIfAborted();
    if (rule.matches(new Date(day))) yield* onDay(rule, day, first, floating);
  }
}

function* starts(rule, low, high, floating, signal) {
  for (const instant of candidates(rule, low, high, floating, signal)) {
    if (instant > high) return;
    if (instant >= low) yield instant;
  }
}

export function nextOccurrence({ timing, timeZone: zone, after, signal }) {
  signal?.throwIfAborted();
  check(Number.isInteger(after) && after >= -MAX_DATE && after < MAX_DATE, invalid);
  const rule = compile({ timing, timeZone: zone }, true);
  // Leap days can be eight years apart at a non-leap century. Keep the
  // search finite even if a rule always falls into a local time gap.
  const high = rule.at ?? Math.min(MAX_DATE, after + 366 * 9 * DAY);
  const { value } = starts(rule, after + 1, high, false, signal).next();
  check(value !== undefined, invalid);
  return value;
}

function series(event) {
  check(!Object.hasOwn(event, 'rrule'), 'UNSUPPORTED_RECURRENCE');
  if (!event.recurrence) return;
  const rule = compile(event.recurrence);
  const first = Date.parse(event.start);
  const duration = Date.parse(event.end) - first;
  check(duration > 0, invalid);
  const changes = new Map();
  for (const change of event.exceptions ?? []) {
    const key = Date.parse(change.originalStart);
    check(!changes.has(key) && Number.isFinite(key), invalid);
    changes.set(key, change);
  }
  const format = event.allDay ? dateOnly : ms => new Date(ms).toISOString();
  function occurrence(key) {
    const change = changes.get(key);
    if (change?.kind === 'cancelled') return;
    const { kind, originalStart, ...overrides } = change ?? {};
    const fields = { ...event, ...overrides };
    if (change?.allDay ?? event.allDay) delete fields.timeZone;
    return {
      ...fields, originalStart: format(key),
      start: change?.start ?? format(key),
      end: change?.end ?? format(key + duration),
      allDay: change?.allDay ?? event.allDay,
    };
  }
  function lookup(key) {
    if (key < first || !Number.isFinite(key)) return;
    if (starts(rule, key, key, event.allDay).next().value === key) return occurrence(key);
  }
  return { rule, changes, first, duration, occurrence, lookup };
}

export function getOccurrence({ event, originalStart }) {
  eventTime(originalStart);
  if ((originalStart.length === 10) !== event.allDay) return;
  const schedule = series(event);
  if (schedule) return schedule.lookup(Date.parse(originalStart));
  if (Date.parse(event.start) === Date.parse(originalStart)) return event;
}

function originals(schedule, range, floating, maxOccurrences, signal) {
  const { rule, first, duration, occurrence, changes } = schedule;
  const window = floating ? dayBounds(range) : range;
  // Include starts before the window whose end still crosses its left edge.
  const low = Math.max(first, Date.parse(window.start) - duration + (floating ? DAY : 1));
  const high = Date.parse(window.end) - (floating ? DAY : 1);
  const results = [];
  if (low > high) return results;
  for (const key of starts(rule, low, high, floating, signal)) {
    if (changes.has(key)) continue;
    results.push(occurrence(key));
    if (results.length === maxOccurrences) break;
  }
  return results;
}

function* replacements({ changes, lookup }, range, floating, signal) {
  // A move may originate arbitrarily far outside the requested range. Check
  // membership directly without widening the scan or inventing occurrences.
  for (const [key, change] of changes) {
    signal?.throwIfAborted();
    if (change.kind !== 'moved' || !overlaps({ ...change, allDay: change.allDay ?? floating }, range)) continue;
    const moved = lookup(key);
    if (moved) yield moved;
  }
}

export function expandOccurrences({ event, range, maxOccurrences = 1000, signal }) {
  signal?.throwIfAborted();
  bounds(range);
  check(Number.isSafeInteger(maxOccurrences) && maxOccurrences > 0, invalid);
  const schedule = series(event);
  if (!schedule) return overlaps(event, range) ? [event] : [];
  const results = originals(schedule, range, event.allDay, maxOccurrences, signal);
  for (const moved of replacements(schedule, range, event.allDay, signal)) results.push(moved);
  return results.sort((a, b) => Date.parse(a.start) - Date.parse(b.start)).slice(0, maxOccurrences);
}
