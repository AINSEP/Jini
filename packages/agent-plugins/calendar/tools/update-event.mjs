import { getOccurrence } from '../lib/recurrence.mjs';
import { fields, normalizeEvent } from '../lib/schemas.mjs';
import { calendarTool, check, target, timeKind } from '../lib/validate.mjs';

function isAllDayUpdate(event) {
  return event.start?.length === 10 || event.allDay === true;
}

function needsTimeZone(event) {
  return !event.timeZone && [event.start, event.end].some((v) => v && timeKind(v) === 'wall');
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
    target(input, ['eventId', 'etag', 'occurrenceStart', 'scope', ...fields], true);
    const { eventId: id, etag, scope, occurrenceStart, ...event } = input;
    check(Object.keys(event).length);
    if (isAllDayUpdate(event)) delete event.timeZone;
    if (needsTimeZone(event)) {
      const current = await store.get({ id, signal });
      event.timeZone = current?.timeZone ?? zone;
    }
    if (scope === 'occurrence') {
      check(event.recurrence === undefined);
      const master = await store.get({ id, signal });
      const current = master?.recurrence && getOccurrence({ event: master, originalStart: occurrenceStart });
      check(current, 'NOT_FOUND');
      const exception = movedException(master, current, event, occurrenceStart);
      const saved = await store.addException({ id, etag, exception, signal });
      return { event: getOccurrence({ event: saved, originalStart: occurrenceStart }) };
    }
    return { event: await store.update({ id, etag, event, signal }) };
  },
  ({ input }) => [`Calendar event or series: ${input.eventId}`]
);
