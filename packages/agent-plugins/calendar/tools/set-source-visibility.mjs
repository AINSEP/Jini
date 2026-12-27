import { calendarTool, check, keys } from '../lib/validate.mjs';

export default calendarTool(async ({ sourcePreferences, input, signal }) => {
  keys(input, ['sourceId', 'visible']);
  const { sourceId, visible } = input;
  check(typeof sourceId === 'string' && sourceId.length > 0 && sourceId.length <= 128);
  check(typeof visible === 'boolean');
  // The host applies a single change atomically so concurrent toggles don't replace each other.
  if (!sourcePreferences) return { error: 'SOURCE_PREFERENCES_UNAVAILABLE' };
  const sources = await sourcePreferences.setVisible({ sourceId, visible, signal });
  // An unknown source must be refused by the store even if it disappeared after an earlier read.
  return sources ? { sources } : { error: 'NOT_FOUND' };
}, ({ input }) => [`Set calendar display visibility for source ${JSON.stringify(input.sourceId)}`]);
