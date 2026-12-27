export const DEFAULT_REPEATED_QUERY_THRESHOLD = 10;

export function queryThreshold(setting: unknown): number {
  // The settings form supplies decimal text and a blank value restores the default.
  if (setting === undefined || setting === '') return DEFAULT_REPEATED_QUERY_THRESHOLD;
  const count = typeof setting === 'string' && /^\d+$/.test(setting) ? Number(setting) : setting;
  if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 2) {
    throw new RangeError('repeatedQueryThreshold must be an integer of at least two.');
  }
  return count;
}
