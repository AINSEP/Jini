import { calendarTool, keys } from '../lib/validate.mjs';

export default calendarTool(async ({ kindPreferences, input, signal }) => {
  keys(input, []);
  if (!kindPreferences) return { error: 'KIND_PREFERENCES_UNAVAILABLE' };
  return { kinds: await kindPreferences.get({ signal }) };
});
