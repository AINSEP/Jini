import { check, keys, timeKind, timeZone } from './validate.mjs';
import { DAY, localTime, wallCandidates } from './timing.mjs';

export function bounds(range) {
  check(range && timeKind(range.start) === 'instant' && timeKind(range.end) === 'instant', 'INVALID_RANGE');
  const length = Date.parse(range.end) - Date.parse(range.start);
  check(length > 0 && length <= 50 * DAY, 'INVALID_RANGE');
  if (range.timeZone !== undefined) timeZone(range.timeZone);
  return range;
}

export function requestedRange(range, zone) {
  keys(range, ['start', 'end', 'timeZone']);
  return bounds({ timeZone: zone, ...range });
}

export function dayBounds(range) {
  const local = (value) => (range.timeZone ? localTime(Date.parse(value), range.timeZone) : value);
  const end = local(range.end);
  // An exclusive midnight touches no part of the following date.
  const midnight = /^T00:00(?::00(?:\.0+)?)?(?:Z|[+-]|$)/.test(end.slice(10));
  const day = end.slice(0, 10);
  return {
    start: local(range.start).slice(0, 10),
    end: midnight ? day : new Date(Date.parse(day) + DAY).toISOString().slice(0, 10),
  };
}

export function overlaps(event, range) {
  const window = event.allDay ? dayBounds(range) : range;
  const start = Date.parse(event.start);
  return (
    start < Date.parse(window.end) &&
    (event.end ? Date.parse(event.end) > Date.parse(window.start) : start >= Date.parse(window.start))
  );
}

export function dayStartMs(date, zone) {
  // Some zones advance their clocks at midnight.
  for (let minute = 0; minute < 1440; minute++) {
    const wall = new Date(date + minute * 60000).toISOString().slice(0, -1);
    const [ms] = wallCandidates(wall, zone);
    if (ms !== undefined) return ms;
  }
  check(false, 'TIME_GAP');
}

export function todayRange(now, zone) {
  const day = Date.parse(localTime(now, zone).slice(0, 10));
  const start = new Date(dayStartMs(day, zone)).toISOString();
  const end = new Date(dayStartMs(day + DAY, zone)).toISOString();
  check(Date.parse(start) < Date.parse(end), 'TIME_GAP');
  return { start, end, timeZone: zone };
}
