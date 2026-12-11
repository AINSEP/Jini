import { fields } from '../lib/schemas.mjs';
import { calendarTool, check, target, timeKind } from '../lib/validate.mjs';

export default calendarTool(
  async ({ store, input, signal, zone }) => {
    target(input, ['eventId', 'etag', ...fields], true);
    const { eventId: id, etag, ...event } = input;
    check(Object.keys(event).length);
    if (!event.timeZone && [event.start, event.end].some((v) => v && timeKind(v) === 'wall')) {
      const current = await store.get({ id, signal });
      event.timeZone = current?.timeZone ?? zone;
    }
    return { event: await store.update({ id, etag, event, signal }) };
  },
  ({ input }) => [`Calendar event or series: ${input.eventId}`]
);
