import { externalEventSources, getHostEvent } from '../lib/host-sources.mjs';
import { requestedRange, todayRange } from '../lib/range.mjs';
import { getOccurrence } from '../lib/recurrence.mjs';
import { calendarTool, check, target } from '../lib/validate.mjs';

async function readHost({ eventSources, eventSourceRegistry, input, signal, zone, nowMs }) {
  check(input.occurrenceStart === undefined);
  const source = externalEventSources(eventSources, eventSourceRegistry).get(input.sourceId);
  check(source, 'NOT_FOUND');
  const range = input.range === undefined ? todayRange(nowMs(), zone) : requestedRange(input.range, zone);
  const event = await getHostEvent({ source, id: input.eventId, range, signal });
  check(event, 'NOT_FOUND');
  return { event };
}

export default calendarTool(async ({ store, eventSources, eventSourceRegistry, input, signal, zone, nowMs = Date.now }) => {
  target(input, ['eventId', 'occurrenceStart', 'sourceId', 'range']);
  // A provider ID distinguishes its records from local events with the same ID.
  if (input.sourceId !== undefined) return readHost({ eventSources, eventSourceRegistry, input, signal, zone, nowMs });
  check(input.range === undefined);
  const event = await store.get({ id: input.eventId, signal });
  check(event, 'NOT_FOUND');
  if (input.occurrenceStart === undefined) return { event };
  const occurrence = getOccurrence({ event, originalStart: input.occurrenceStart });
  check(occurrence, 'NOT_FOUND');
  return { event: occurrence };
});
