import { bounds, dayBounds, overlaps } from './range.mjs';
import { compile, starts } from './recurrence-rule.mjs';
import { DAY } from './timing.mjs';
import { check, eventTime } from './validate.mjs';

const invalid = 'INVALID_RECURRENCE';
export const defaultMaxOccurrences = 1000;

export function validateRecurrence(recurrence) {
  compile(recurrence);
  return recurrence;
}

function dateOnly(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

function occurrenceFields(event, change) {
  const { kind, originalStart, ...overrides } = change ?? {};
  const fields = { ...event, ...overrides, allDay: change?.allDay ?? event.allDay };
  if (fields.allDay) delete fields.timeZone;
  return fields;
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
    const fields = occurrenceFields(event, change);
    return {
      ...fields, originalStart: format(key),
      start: change?.start ?? format(key),
      end: change?.end ?? format(key + duration),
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

export function expandOccurrences({ event, range, maxOccurrences = defaultMaxOccurrences, signal }) {
  signal?.throwIfAborted();
  bounds(range);
  check(Number.isSafeInteger(maxOccurrences) && maxOccurrences > 0, invalid);
  const schedule = series(event);
  if (!schedule) return overlaps(event, range) ? [event] : [];
  const results = originals(schedule, range, event.allDay, maxOccurrences, signal);
  for (const moved of replacements(schedule, range, event.allDay, signal)) results.push(moved);
  return results.sort((a, b) => Date.parse(a.start) - Date.parse(b.start)).slice(0, maxOccurrences);
}
