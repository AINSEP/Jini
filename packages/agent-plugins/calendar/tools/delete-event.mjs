import { calendarTool, target } from '../lib/validate.mjs';

export default calendarTool(
  async ({ store, input, signal }) => {
    target(input, ['eventId', 'etag', 'occurrenceStart', 'scope'], true);
    const ref = { id: input.eventId, etag: input.etag, signal };
    if (input.scope === 'occurrence') {
      const exception = { kind: 'cancelled', originalStart: input.occurrenceStart };
      await store.addException({ ...ref, exception });
    } else await store.delete(ref);
    return { deleted: true };
  },
  ({ input }) => [`Delete calendar event or series: ${input.eventId}`]
);
