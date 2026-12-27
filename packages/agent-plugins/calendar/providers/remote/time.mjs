import { localTime, offsetAt } from '../../lib/timing.mjs';
import { isFixedOffset, timeKind, timeZone } from '../../lib/validate.mjs';

export function instant(value) {
  // This provider requires seconds and an explicit offset on timestamp fields.
  if (timeKind(value) !== 'instant' || value[16] !== ':' || value.startsWith('0000')) {
    throw new Error('Use RFC 3339 timestamps with explicit offsets.');
  }
  return Date.parse(value);
}

export function range(from, to) {
  const start = instant(from);
  const end = instant(to);
  if (start >= end) throw new Error('The time range must end after it starts.');
  return { start, end };
}

export function inZone(milliseconds, zone) {
  const offsetMinutes = offsetAt(milliseconds, zone) / 60_000;
  const wall = localTime(milliseconds, zone).replace(/\.000$/u, '');
  if (offsetMinutes === 0) return wall + 'Z';
  const hours = String(Math.floor(Math.abs(offsetMinutes) / 60)).padStart(2, '0');
  const minutes = String(Math.abs(offsetMinutes) % 60).padStart(2, '0');
  return wall + (offsetMinutes < 0 ? '-' : '+') + hours + ':' + minutes;
}

function allDayTiming(start, end, zone) {
  // A date-only appointment has an exclusive end and is independent of the time zone.
  if (start >= end || zone !== undefined || start.startsWith('0000')) {
    throw new Error('Use an exclusive end date and omit timeZone for all-day events.');
  }
  return { start: { date: start }, end: { date: end } };
}

// The provider expects a named zone for response formatting. Render fixed offsets locally.
export const providerZone = zone => isFixedOffset(zone) ? 'UTC' : zone;

export function eventTiming({ start, end, timeZone: zone }) {
  if (timeKind(start) === 'date' && timeKind(end) === 'date') return allDayTiming(start, end, zone);
  const times = range(start, end);
  if (zone === undefined) return { start: { dateTime: start }, end: { dateTime: end } };
  timeZone(zone);
  // Reject offsets that display a different local time in the named zone.
  if (!inZone(times.start, zone).startsWith(start.slice(0, 19)) ||
      !inZone(times.end, zone).startsWith(end.slice(0, 19))) {
    throw new Error('Use the UTC offset in effect at each event time in the selected time zone.');
  }
  // Each timestamp already carries the fixed offset. The provider's zone field takes names.
  const displayZone = isFixedOffset(zone) ? {} : { timeZone: zone };
  return { start: { dateTime: start, ...displayZone }, end: { dateTime: end, ...displayZone } };
}
