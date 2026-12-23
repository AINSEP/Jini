import { describeWrite, namedEvent } from '../lib/identity.mjs';
import { calendarTool, target } from '../lib/validate.mjs';

export default calendarTool(
  async ({ store, input, signal }) => {
    target(input, ['eventId', 'etag', 'occurrenceStart', 'scope', 'currentTitle', 'currentStart'], true);
    await namedEvent({ store, input, signal });
    const ref = { id: input.eventId, etag: input.etag, signal };
    if (input.scope === 'occurrence') {
      const exception = { kind: 'cancelled', originalStart: input.occurrenceStart };
      await store.addException({ ...ref, exception });
    } else await store.delete(ref);
    return { deleted: true };
  },
  ({ input }) => describeWrite('Delete', input)
);
