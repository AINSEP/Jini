import { dayStartMs, requestedRange, todayRange } from '../lib/range.mjs';
import { listHostEvents } from '../lib/host-sources.mjs';
import { expandOccurrences } from '../lib/recurrence.mjs';
import { calendarTool, check, keys } from '../lib/validate.mjs';

function search(input, zone, nowMs) {
  keys(input, ['range', 'query', 'limit']);
  const { limit = 100, query = '' } = input;
  check(Number.isInteger(limit) && limit >= 1 && limit <= 200 && typeof query === 'string');
  const range = input.range === undefined ? todayRange(nowMs(), zone) : requestedRange(input.range, zone);
  return { range, limit, query: query.toLowerCase() };
}

function matches(event, query) {
  return [event.title, event.location, event.notes, event.label].some(value => value?.toLowerCase().includes(query));
}

export default calendarTool(async ({ store, eventSources, eventSourceRegistry, input, signal, zone, nowMs = Date.now }) => {
  const { range, limit, query } = search(input, zone, nowMs);
  const events = [];
  const skipped = [];
  const onSkipped = ({ id }) => skipped.push(id);
  for (const event of await store.listByRange({ ...range, signal, onSkipped })) {
    for (const row of expandOccurrences({ event, range, signal })) {
      if (matches(row, query)) events.push(row);
    }
  }
  // Floating dates begin in the bound workspace zone. Resolve each local day only once per list.
  const days = new Map();
  function startMs(row) {
    if (!row.allDay) return Date.parse(row.start);
    if (!days.has(row.start)) days.set(row.start, dayStartMs(Date.parse(row.start), zone));
    return days.get(row.start);
  }
  const hosted = await listHostEvents({ eventSources, eventSourceRegistry, range, signal });
  const sorted = events.concat(hosted.events.filter(row => matches(row, query)));
  sorted.sort((a, b) => startMs(a) - startMs(b));
  return {
    events: sorted.slice(0, limit), ...(skipped.length ? { skipped } : {}),
    ...(hosted.unavailableSources.length ? { unavailableSources: hosted.unavailableSources } : {}),
  };
});
