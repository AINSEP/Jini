import { calendarTool, check, keys } from '../lib/validate.mjs';

export default calendarTool(async ({ kindPreferences, input, signal }) => {
  keys(input, ['kindId', 'visible']);
  const { kindId, visible } = input;
  check(typeof kindId === 'string' && kindId.length > 0);
  check(typeof visible === 'boolean');
  if (!kindPreferences) return { error: 'KIND_PREFERENCES_UNAVAILABLE' };
  // The host saves a one-kind patch so concurrent changes do not overwrite each other.
  const kinds = await kindPreferences.setVisible({ kindId, visible, signal });
  return kinds ? { kinds } : { error: 'NOT_FOUND' };
}, ({ input }) => [`Set calendar display visibility for item kind ${JSON.stringify(input.kindId)}`]);
