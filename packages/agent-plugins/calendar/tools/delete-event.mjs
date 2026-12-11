import { calendarTool, target } from '../lib/validate.mjs';

export default calendarTool(
  async ({ store, input, signal }) => {
    target(input, ['eventId', 'etag'], true);
    await store.delete({ id: input.eventId, etag: input.etag, signal });
    return { deleted: true };
  },
  ({ input }) => [`Delete calendar event or series: ${input.eventId}`]
);
