import { workspaceAvailability } from '../lib/availability.mjs';
import { formatSpan } from '../lib/intervals.mjs';
import { requestedRange } from '../lib/range.mjs';
import { calendarTool, keys } from '../lib/validate.mjs';

export default calendarTool(async ({ store, input, signal, zone }) => {
  keys(input, ['range']);
  const range = requestedRange(input.range, zone);
  const { window, busy, free, complete } = await workspaceAvailability({ store, range, signal });
  return { range: { ...formatSpan(window), timeZone: range.timeZone }, complete, busy: busy.map(formatSpan), free: free.map(formatSpan) };
});
