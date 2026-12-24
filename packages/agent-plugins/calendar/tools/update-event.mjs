import { describeWrite, namedEvent } from '../lib/identity.mjs';
import { getOccurrence } from '../lib/recurrence.mjs';
import { fields, normalizeEvent } from '../lib/schemas.mjs';
import { calendarTool, check, target, timeKind } from '../lib/validate.mjs';

function isAllDayUpdate(event) {
  return event.start?.length === 10 || event.allDay === true;
}

function needsTimeZone(event) {
  // A null zone asks to remove it, so none is filled in: a wall time sent with it is refused.
  return event.timeZone !== null && !event.timeZone && [event.start, event.end].some((v) => v && timeKind(v) === 'wall');
}

function movedException(master, current, event, occurrenceStart) {
  const { recurrence, exceptions, ...fields } = current;
  const updated = normalizeEvent(event, fields);
  const exception = { kind: 'moved', originalStart: occurrenceStart, ...updated };
  for (const key of ['title', 'notes', 'location', 'timeZone']) {
    if (updated[key] === master[key]) delete exception[key];
  }
  return exception;
}

export default calendarTool(
  async ({ store, input, signal, zone }) => {
    target(input, ['eventId', 'etag', 'occurrenceStart', 'scope', 'currentTitle', 'currentStart', ...fields], true);
    const { eventId: id, etag, scope, occurrenceStart, currentTitle, currentStart, ...event } = input;
    check(Object.keys(event).length);
    const { master, current } = await namedEvent({ store, input, signal });
    if (isAllDayUpdate(event)) delete event.timeZone;
    if (needsTimeZone(event)) event.timeZone = master.timeZone ?? zone;
    if (scope === 'occurrence') {
      // One moved date only overrides the series. It cannot remove a field.
      check(event.recurrence === undefined && !Object.values(event).includes(null));
      const exception = movedException(master, current, event, occurrenceStart);
      const saved = await store.addException({ id, etag, exception, signal });
      return { event: getOccurrence({ event: saved, originalStart: occurrenceStart }) };
    }
    return { event: await store.update({ id, etag, event, signal }) };
  },
  ({ input }) => describeWrite('Change', input)
);
