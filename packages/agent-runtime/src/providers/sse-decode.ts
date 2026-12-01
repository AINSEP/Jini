/** Parses an SSE frame as a JSON object; malformed and non-object payloads are ignored. */
export function parseSseJsonRecord({ raw }: { raw: string }, _optional: Record<string, never> = {}): Record<string, unknown> | null {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  return typeof data === 'object' && data !== null && !Array.isArray(data) ? data as Record<string, unknown> : null;
}
