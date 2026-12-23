import { bounds, dayStartMs, todayRange } from '../lib/range.mjs';
import { expandOccurrences } from '../lib/recurrence.mjs';
import { calendarTool, check, keys } from '../lib/validate.mjs';

function search(input, zone, nowMs) {
  keys(input, ['range', 'query', 'limit']);
  const { limit = 100, query = '' } = input;
  check(Number.isInteger(limit) && limit >= 1 && limit <= 200 && typeof query === 'string');
  if (input.range !== undefined) keys(input.range, ['start', 'end', 'timeZone']);
  const range = input.range ? bounds({ timeZone: zone, ...input.range }) : todayRange(nowMs(), zone);
  return { range, limit, query: query.toLowerCase() };
}

export default calendarTool(async ({ store, input, signal, zone, nowMs = Date.now }) => {
  const { range, limit, query } = search(input, zone, nowMs);
  const events = [];
  const skipped = [];
  const onSkipped = ({ id }) => skipped.push(id);
  for (const event of await store.listByRange({ ...range, signal, onSkipped })) {
    for (const row of expandOccurrences({ event, range, signal })) {
      const matches = [row.title, row.location, row.notes].some(value => value?.toLowerCase().includes(query));
      if (matches) events.push(row);
    }
  }
  // Floating dates begin in the bound workspace zone. Resolve each local day only once per list.
  const days = new Map();
  function startMs(row) {
    if (!row.allDay) return Date.parse(row.start);
    if (!days.has(row.start)) days.set(row.start, dayStartMs(Date.parse(row.start), zone));
    return days.get(row.start);
  }
  events.sort((a, b) => startMs(a) - startMs(b));
  return { events: events.slice(0, limit), ...(skipped.length ? { skipped } : {}) };
});
