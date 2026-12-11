import { fields } from '../lib/schemas.mjs';
import { calendarTool, keys } from '../lib/validate.mjs';

export default calendarTool(
  async ({ store, input, signal, zone }) => {
    keys(input, fields);
    const event = await store.create({ event: { timeZone: zone, ...input }, signal });
    return { event };
  },
  ({ input }) => [`New calendar event: ${input.title.trim().slice(0, 160)}`]
);
