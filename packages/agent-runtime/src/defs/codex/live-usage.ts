import type { Frame } from '@jini-ai/core/contracts/agents/live-chat-session';

const FIELDS = ['inputTokens', 'outputTokens', 'cachedInputTokens', 'reasoningOutputTokens', 'totalTokens'] as const;

/** One reply's token counts so far, with the thread totals last seen. */
export interface CodexReplyUsage {
  readonly seen: Readonly<Record<string, number>>;
  readonly sum: Readonly<Record<string, number>>;
  /** Input tokens of the latest model call alone: how full the context is. */
  readonly lastCallInputTokens?: number;
}

const count = (value: unknown) => (typeof value === 'number' ? value : 0);

function lastCallInput(last: Frame, reply: CodexReplyUsage | undefined): Pick<CodexReplyUsage, 'lastCallInputTokens'> {
  if (typeof last.inputTokens === 'number') return { lastCallInputTokens: last.inputTokens };
  return reply?.lastCallInputTokens === undefined ? {} : { lastCallInputTokens: reply.lastCallInputTokens };
}

function currentCount(field: string, total: Frame, last: Frame, seen: Readonly<Record<string, number>>): unknown {
  // A thread-wide total without a first-call count cannot be attributed to this reply.
  if (field === 'totalTokens' && seen[field] === undefined && typeof last[field] !== 'number') return undefined;
  return total[field];
}

/**
 * Add one `thread/tokenUsage/updated` report to a reply. `last` covers only the latest model call,
 * so the reply is counted from the thread's running `total`: it starts at the first report's
 * `total` minus its `last`, then adds each increase. Compaction can lower the total, which adds
 * nothing and becomes the new starting point.
 */
export function addCodexUsage(reply: CodexReplyUsage | undefined, tokenUsage: Frame | undefined): CodexReplyUsage | undefined {
  const total = tokenUsage?.total as Frame | undefined;
  if (!total) return reply;
  const last = (tokenUsage?.last ?? {}) as Frame;
  const seen: Record<string, number> = { ...reply?.seen };
  const sum: Record<string, number> = { ...reply?.sum };
  for (const field of FIELDS) {
    const now = currentCount(field, total, last, seen);
    if (typeof now !== 'number') continue;
    const before = seen[field] ?? now - count(last[field]);
    sum[field] = count(sum[field]) + Math.max(0, now - before);
    seen[field] = now;
  }
  return { seen, sum, ...lastCallInput(last, reply) };
}
