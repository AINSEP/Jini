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
      return { deleted: true };
    }
    // A store with a Trash says how to restore what was just removed.
    const removed = await store.delete(ref);
    return { deleted: true, ...(removed?.etag ? { etag: removed.etag, deletedAt: removed.deletedAt } : {}) };
  },
  ({ input }) => describeWrite('Delete', input)
);
