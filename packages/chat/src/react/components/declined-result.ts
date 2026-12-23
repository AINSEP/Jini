/**
 * Fields a bare "the person said no" result carries. Anything else is a tool's own data (an order
 * that is now cancelled, say), which is an answer and not a refusal.
 */
const DECLINE_FIELDS: ReadonlySet<string> = new Set(['cancelled', 'note', 'reason']);

function isDeclined(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  if (record.cancelled !== true) return false;
  return record.executed === false || Object.keys(record).every((key) => DECLINE_FIELDS.has(key));
}

/** A declined result, or a batch in which every item was declined. @complexity O(n) items. */
function isDeclinedBody(body: unknown): boolean {
  if (isDeclined(body)) return true;
  const batch = body as { batch?: unknown; results?: unknown } | null | undefined;
  if (batch?.batch !== true || !Array.isArray(batch.results) || batch.results.length === 0) return false;
  return batch.results.every((item) => (item as { result?: { cancelled?: unknown } | null } | null)?.result?.cancelled === true);
}

/**
 * Whether a finished call did nothing because the person declined it, at the top of its content or
 * under the daemon's `{executionId, status, output}` envelope. A declined confirmation is a normal
 * tool return, so neither `isError` nor the call status can say so. @complexity O(r) content bytes.
 */
export function isDeclinedResultContent({ content }: { content: string }, _options = {}): boolean {
  if (!content.includes('"cancelled"')) return false;
  try {
    const parsed = JSON.parse(content) as { output?: unknown } | null;
    return isDeclinedBody(parsed) || isDeclinedBody(parsed?.output);
  } catch { return false; }
}
