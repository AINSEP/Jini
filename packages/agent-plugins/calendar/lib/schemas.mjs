import { check, eventTime, keys } from './validate.mjs';
import { eventTiming } from './timing.mjs';
import { validateRecurrence } from './recurrence.mjs';

export { eventTime, timeZone } from './validate.mjs';
export { bounds } from './range.mjs';

export function span({ start, end }) {
  eventTime(start);
  eventTime(end);
  check((start.length === 10) === (end.length === 10) && Date.parse(start) < Date.parse(end), 'INVALID_SPAN');
  return { start, end };
}

export const fields = ['title', 'start', 'end', 'allDay', 'timeZone', 'location', 'notes', 'recurrence'];

function exception(value, allDay, seen) {
  const moved = value?.kind === 'moved';
  keys(value, moved ? ['kind', 'originalStart', 'start', 'end', 'allDay', 'title', 'notes', 'location', 'timeZone'] : ['kind', 'originalStart']);
  check(moved || value.kind === 'cancelled');
  const original = eventTime(value.originalStart);
  check((original.length === 10) === allDay);
  check(!seen.has(Date.parse(original)), 'DUPLICATE_EXCEPTION');
  seen.add(Date.parse(original));
  if (!moved) return { ...value };
  span(value);
  const target = value.allDay ?? allDay;
  check(target === (value.start.length === 10), 'INVALID_SPAN');
  const { kind, originalStart, ...patch } = value;
  const normalized = normalizeEvent({ title: 'Occurrence', ...patch });
  if (patch.title === undefined) delete normalized.title;
  return { kind, originalStart, ...normalized };
}

function series(input, previous, allDay) {
  const recurrence = input.recurrence === undefined ? previous?.recurrence : input.recurrence;
  if (recurrence === undefined || recurrence === null) {
    check(input.exceptions === undefined && (recurrence !== null || previous));
    return {};
  }
  const result = { recurrence: structuredClone(validateRecurrence(recurrence)) };
  const exceptions = input.exceptions === undefined ? previous?.exceptions : input.exceptions;
  if (exceptions !== undefined) {
    check(Array.isArray(exceptions));
    const seen = new Set();
    result.exceptions = exceptions.map((value) => exception(value, allDay, seen));
  }
  return result;
}

export function normalizeEvent(input, previous) {
  keys(input, [...fields, 'exceptions']);
  check(Object.values(input).every((v) => v !== undefined));
  const merged = { ...previous, ...input };
  check(typeof merged.title === 'string');
  const title = merged.title.trim();
  check(title.length && title.length <= 160);
  const timing = eventTiming(input, previous);
  const result = { title, ...timing, ...series(input, previous, timing.allDay) };
  for (const [key, limit] of [
    ['location', 1024],
    ['notes', 8192],
  ]) {
    const text = merged[key];
    if (text === undefined) continue;
    check(typeof text === 'string' && text.length <= limit);
    result[key] = text;
  }
  return result;
}
