export function recordValue(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function equalArrays(left: readonly unknown[], right: unknown): boolean {
  return Array.isArray(right) && left.length === right.length && left.every((item, index) => equalValue(item, right[index]));
}

function equalRecords(left: Record<string, unknown>, right: Record<string, unknown>): boolean {
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length
    && keys.every(key => Object.hasOwn(right, key) && equalValue(left[key], right[key]));
}

/** JSON object key order is not an edit. Array order, including children, is. */
export function equalValue(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (Array.isArray(left)) return equalArrays(left, right);
  if (recordValue(left) && recordValue(right)) return equalRecords(left, right);
  return false;
}
