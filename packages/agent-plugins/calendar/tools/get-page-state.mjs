import { calendarTool, keys } from '../lib/validate.mjs';

export default calendarTool(async ({ readPageState, input, signal }) => {
  keys(input === undefined ? {} : input, []);
  if (!readPageState) return { error: 'CALENDAR_PAGE_UNAVAILABLE' };
  const page = await readPageState({ signal });
  signal?.throwIfAborted();
  return page ? { page } : { error: 'CALENDAR_PAGE_UNAVAILABLE' };
});
