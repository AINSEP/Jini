import { workspaceSlots } from '../lib/availability.mjs';
import { requestedRange } from '../lib/range.mjs';
import { calendarTool, keys } from '../lib/validate.mjs';

export default calendarTool(async ({ store, input, signal, zone }) => {
  keys(input, ['range', 'durationMinutes', 'limit']);
  const range = requestedRange(input.range, zone);
  return workspaceSlots({ store, range, signal }, input);
});
