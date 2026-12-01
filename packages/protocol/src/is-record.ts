/** Arrays are JSON-RPC batches, not single messages; keep them out of record-shaped input. */
export function isRecord(required: { value: unknown }, _optional: Record<string, never> = {}): required is { value: Record<string, unknown> } {
  const { value } = required;
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
