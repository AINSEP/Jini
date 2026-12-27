import { calendarTool, keys } from '../lib/validate.mjs';

export default calendarTool(async ({ sourcePreferences, input, signal }) => {
  keys(input, []);
  // A workspace may expose calendar events without a display preferences store.
  if (!sourcePreferences) return { error: 'SOURCE_PREFERENCES_UNAVAILABLE' };
  return { sources: await sourcePreferences.get({ signal }) };
});
