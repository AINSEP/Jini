import { bounds, todayRange } from '../lib/range.mjs';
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
  for (const event of await store.listByRange({ ...range, signal })) {
    if (![event.title, event.location, event.notes].some((value) => value?.toLowerCase().includes(query)))
      continue;
    events.push(...expandOccurrences({ event, range, signal, maxOccurrences: limit }));
    events.sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
    if (events.length > limit) events.length = limit;
  }
  return { events };
});
