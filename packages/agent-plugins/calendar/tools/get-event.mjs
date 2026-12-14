import { getOccurrence } from '../lib/recurrence.mjs';
import { calendarTool, check, target } from '../lib/validate.mjs';

export default calendarTool(async ({ store, input, signal }) => {
  target(input, ['eventId', 'occurrenceStart']);
  const event = await store.get({ id: input.eventId, signal });
  check(event, 'NOT_FOUND');
  if (input.occurrenceStart === undefined) return { event };
  const occurrence = getOccurrence({ event, originalStart: input.occurrenceStart });
  check(occurrence, 'NOT_FOUND');
  return { event: occurrence };
});
