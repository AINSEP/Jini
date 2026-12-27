import { workspaceAvailability } from '../lib/availability.mjs';
import { formatSpan } from '../lib/intervals.mjs';
import { requestedRange } from '../lib/range.mjs';
import { calendarTool, check, keys } from '../lib/validate.mjs';

function slotsIn(free, duration, limit) {
  const slots = [];
  for (const span of free) {
    for (let start = span.start; start + duration <= span.end; start += duration) {
      slots.push(formatSpan({ start, end: start + duration }));
      // Return the earliest non-overlapping options without filling the whole range.
      if (slots.length === limit) return slots;
    }
  }
  return slots;
}

export default calendarTool(async ({ store, input, signal, zone }) => {
  keys(input, ['range', 'durationMinutes', 'limit']);
  const { durationMinutes, limit = 5 } = input;
  check(Number.isSafeInteger(durationMinutes) && durationMinutes >= 1);
  check(Number.isInteger(limit) && limit >= 1 && limit <= 200);
  const range = requestedRange(input.range, zone);
  const { window, free, complete } = await workspaceAvailability({ store, range, signal });
  return { range: { ...formatSpan(window), timeZone: range.timeZone }, complete, slots: slotsIn(free, durationMinutes * 60_000, limit) };
});
