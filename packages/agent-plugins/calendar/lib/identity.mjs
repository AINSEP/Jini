import { getOccurrence } from './recurrence.mjs';
import { check, eventTime } from './validate.mjs';

function matches(event, { currentTitle, currentStart }) {
  return event?.title === currentTitle
    && event.start.length === currentStart.length
    && Date.parse(event.start) === Date.parse(currentStart);
}

// A series can be named by its first date or by any date the listing showed.
function seriesDates(master, currentStart) {
  if (!master.recurrence) return [master];
  const moved = (master.exceptions ?? [])
    .filter((item) => item.kind === 'moved' && Date.parse(item.start) === Date.parse(currentStart));
  const originals = [currentStart, ...moved.map((item) => item.originalStart)];
  return [master, ...originals.map((originalStart) => getOccurrence({ event: master, originalStart }))];
}

// Refuses a write unless the caller can name the event it is about to change.
export async function namedEvent({ store, input, signal }) {
  const { eventId: id, etag, scope, occurrenceStart, currentTitle, currentStart } = input;
  check(typeof currentTitle === 'string');
  eventTime(currentStart);
  const master = await store.get({ id, signal });
  check(master, 'NOT_FOUND');
  check(master.etag === etag, 'CHANGED');
  if (scope !== 'occurrence') {
    check(seriesDates(master, currentStart).some((event) => matches(event, input)), 'EVENT_MISMATCH');
    return { master };
  }
  const current = master.recurrence && getOccurrence({ event: master, originalStart: occurrenceStart });
  check(current, 'NOT_FOUND');
  check(matches(current, { currentTitle, currentStart }), 'EVENT_MISMATCH');
  return { master, current };
}

export function describeWrite(verb, input) {
  const reach = input.scope === 'occurrence'
    ? 'one occurrence of a repeating series'
    : 'the whole event, including every occurrence if it repeats';
  return [`${verb} calendar event ${JSON.stringify(input.currentTitle ?? '')} starting ${input.currentStart}: ${reach} (${input.eventId})`];
}
