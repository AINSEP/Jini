import { timeZone as checkZone } from '../../lib/validate.mjs';
import { calendarId, request } from './http.mjs';
import { inZone, providerZone, range } from './time.mjs';

function clippedBusy(entry, window) {
  if (entry?.errors?.length || !Array.isArray(entry?.busy)) return null;
  try {
    return entry.busy.map(({ start, end }) => range(start, end))
      .map(span => ({ start: Math.max(window.start, span.start), end: Math.min(window.end, span.end) }))
      .filter(span => span.start < span.end);
  } catch {
    // Treat invalid provider times as unknown so we never report a false opening.
    return null;
  }
}

function openWindows(busy, window) {
  const free = [];
  let cursor = window.start;
  for (const span of busy.toSorted((a, b) => a.start - b.start)) {
    if (span.start > cursor) free.push({ start: cursor, end: span.start });
    cursor = Math.max(cursor, span.end);
  }
  if (cursor < window.end) free.push({ start: cursor, end: window.end });
  return free;
}

function returnedPrimary(calendars, groups, ids) {
  const unmatched = Object.keys(calendars).filter(key => !ids.includes(key));
  // The provider can return "primary" under an account ID. Reject ambiguous aliases.
  return Object.keys(groups).length === 0 && unmatched.length === 1 ? unmatched[0] : 'primary';
}

function inspectCalendars({ calendars = {}, groups = {} }, ids, window) {
  const primary = returnedPrimary(calendars, groups, ids);
  const busy = [];
  const unavailable = [];
  for (const id of ids) {
    const key = id === 'primary' && !Object.hasOwn(calendars, id) ? primary : id;
    // Group responses represent an expansion, not one calendar's reliable availability.
    const spans = !Object.hasOwn(groups, id) && Object.hasOwn(calendars, key) ? clippedBusy(calendars[key], window) : null;
    if (spans === null) unavailable.push({ calendarId: id, status: 'Availability unavailable' });
    else busy.push(...spans.map(span => ({ calendarId: id, ...span })));
  }
  return { busy, unavailable };
}

export async function freeBusy({ calendarIds = ['primary'], timeMin, timeMax, timeZone }, context) {
  if (!Array.isArray(calendarIds) || calendarIds.length < 1 || calendarIds.length > 10) {
    throw new Error('Supply 1 to 10 calendar IDs.');
  }
  const ids = [...new Set(calendarIds.map(calendarId))];
  const window = range(timeMin, timeMax);
  checkZone(timeZone);
  const body = { timeMin, timeMax, timeZone: providerZone(timeZone), groupExpansionMax: 1, calendarExpansionMax: ids.length,
    items: ids.map(id => ({ id })) };
  const response = await request({ path: 'freeBusy', method: 'POST', body }, context);
  const { busy, unavailable } = inspectCalendars(response, ids, window);
  const format = span => ({ ...span, start: inZone(span.start, timeZone), end: inZone(span.end, timeZone) });
  const complete = unavailable.length === 0;
  // Only present common free time when every requested calendar was resolved.
  const free = complete ? openWindows(busy, window).map(span => ({
    ...format(span), minutes: (span.end - span.start) / 60_000,
  })) : [];
  return { timeZone, ...format(window), complete, busy: busy.map(format), unavailable, free };
}
