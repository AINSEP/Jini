import { check, timeKind, timeZone } from './validate.mjs';

export const DAY = 86400000;
export const CALENDAR_TIME_REFUSALS = Object.freeze([
  'TIME_GAP',
  'TIME_AMBIGUOUS',
  'INVALID_TIME',
  'INVALID_TIME_ZONE',
  'INVALID_SPAN',
]);

// Formatting is the inner loop of expansion. Bound cached formatter count across workspaces.
const formats = new Map();
export function localTime(ms, zone) {
  if (!formats.has(zone)) {
    if (formats.size >= 32) formats.delete(formats.keys().next().value);
    formats.set(
      zone,
      new Intl.DateTimeFormat('sv-SE', {
        timeZone: timeZone(zone),
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23',
      })
    );
  }
  return formats.get(zone).format(ms).replace(' ', 'T') + new Date(ms).toISOString().slice(-5, -1);
}

export function offsetAt(ms, zone) {
  return Date.parse(localTime(ms, zone) + 'Z') - ms;
}

// Both neighboring days matter at a fold. Only offsets that reproduce the requested
// wall clock are real candidates, including for non-hour transitions.
export function wallCandidates(local, zone) {
  const wall = Date.parse(local + 'Z');
  const offsets = new Set([-DAY, 0, DAY].map((delta) => offsetAt(wall + delta, zone)));
  return [...offsets]
    .map((offset) => wall - offset)
    .filter((ms) => ms + offsetAt(ms, zone) === wall)
    .sort((a, b) => a - b);
}

export function resolveTime(value, zone) {
  if (timeKind(value) !== 'wall') return value;
  const matches = wallCandidates(value, zone);
  check(matches.length, 'TIME_GAP');
  check(matches.length === 1, 'TIME_AMBIGUOUS');
  return new Date(matches[0]).toISOString();
}

export function shiftedEnd(start, previous) {
  const dateOnly = start.length === 10;
  const duration = previous
    ? Date.parse(previous.end) - Date.parse(previous.start)
    : dateOnly
    ? DAY
    : 3600000;
  const end = new Date(Date.parse(start) + duration).toISOString();
  return dateOnly ? end.slice(0, 10) : end;
}

function resolveEnd(input, previous, zone, start) {
  if (input.end !== undefined) return resolveTime(input.end, zone);
  if (previous && input.start === undefined) return previous.end;
  return shiftedEnd(start, previous);
}

export function eventTiming(input, previous) {
  const zone = input.timeZone === undefined ? previous?.timeZone : input.timeZone;
  if (zone !== undefined) timeZone(zone);
  const start = resolveTime(input.start === undefined ? previous?.start : input.start, zone);
  const allDay = start.length === 10;
  return finishSpan({ input, previous, zone, start, allDay });
}

function finishSpan({ input, previous, zone, start, allDay }) {
  if (input.allDay !== undefined) check(input.allDay === allDay, 'INVALID_SPAN');
  if (previous && previous.allDay !== allDay) check(input.start && input.end, 'INVALID_SPAN');
  const end = resolveEnd(input, previous, zone, start);
  check((end.length === 10) === allDay && Date.parse(start) < Date.parse(end), 'INVALID_SPAN');
  const result = { start, end, allDay };
  // Date-only bounds float, but converting them to wall times can reuse the saved zone.
  if (zone) result.timeZone = zone;
  return result;
}
