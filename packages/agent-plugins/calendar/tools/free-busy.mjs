import { workspaceFreeBusy } from '../lib/availability.mjs';
import { requestedRange } from '../lib/range.mjs';
import { calendarTool, keys } from '../lib/validate.mjs';

export default calendarTool(async ({ store, input, signal, zone }) => {
  keys(input, ['range']);
  const range = requestedRange(input.range, zone);
  return workspaceFreeBusy({ store, range, signal });
});
