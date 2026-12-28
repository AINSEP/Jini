import { createHash } from 'node:crypto';
import { observed } from '@jini-ai/core/errors/idioms';
import { RoutineJobError, type RoutineJobHandler, type RoutineJobOutcome, type RoutineMatch } from './handlers.js';

interface FeedWatchInput { url: string }

export interface FeedWatchDependencies {
  /** Use the host's authorized GET implementation, including egress and redirect checks. */
  fetch(input: { url: string; signal: AbortSignal }): Promise<Response>;
  /** Bounded body reader, such as `readFetchResponseText` from `@jini-ai/platform/fetch-with-timeout`. */
  readText(
    required: { response: Response; signal: AbortSignal },
    optional: { maxResponseBytes: number; strictUtf8: boolean },
  ): Promise<string>;
  parse?: (input: { url: string; text: string }) => readonly RoutineMatch[];
}

function parseWebUrl(value: unknown): URL | undefined {
  const url = typeof value === 'string' ? URL.parse(value) : null;
  // Only ordinary web URLs belong in feed inputs and alert links.
  if (!url || !['http:', 'https:'].includes(url.protocol)) return undefined;
  // Bound stored links and prevent embedded credentials from reaching routine notifications.
  if (url.href.length > 2048 || url.username || url.password) return undefined;
  return url;
}

function jsonFeedItem(item: unknown): RoutineMatch | undefined {
  // Individual malformed entries should not hide valid entries from the same feed.
  if (typeof item !== 'object' || item === null) return undefined;
  const { id, title, url } = item as Record<string, unknown>;
  if (typeof id !== 'string' || !id.trim()) return undefined;
  const link = parseWebUrl(url)?.href;
  return {
    key: id,
    title: typeof title === 'string' && title.trim() ? title : (link ?? 'Feed item'),
    ...(link ? { url: link } : {}),
  };
}

export function parseJsonFeed({ text }: { text: string }): RoutineMatch[] {
  const feed = JSON.parse(text) as { version?: unknown; items?: unknown } | null;
  const version = feed?.version;
  // Distinguish an unsupported response format from an empty valid feed.
  if (!Array.isArray(feed?.items) ||
      (version !== 'https://jsonfeed.org/version/1' && version !== 'https://jsonfeed.org/version/1.1')) {
    throw new RoutineJobError('FEED_FORMAT', 'Expected a JSON Feed document.');
  }
  return feed.items.flatMap(item => jsonFeedItem(item) ?? []);
}

function scopedMatches(url: string, items: readonly RoutineMatch[]): RoutineMatch[] {
  const matches = new Map<string, RoutineMatch>();
  for (const item of items) {
    // Routines persist at most 200 candidate matches per run.
    if (matches.size === 200) break;
    // A blank parser key cannot identify which entries are new.
    if (!item.key.trim()) throw new RoutineJobError('FEED_ITEM_KEY', 'Feed entries need a stable key.');
    // A source change must not reuse another source's checkpoints.
    const key = createHash('sha256').update(JSON.stringify([url, item.key])).digest('hex');
    // Keep the first occurrence of a repeated key in the source order.
    if (!matches.has(key)) {
      const link = parseWebUrl(item.url)?.href;
      matches.set(key, { key, title: item.title.slice(0, 500), ...(link ? { url: link } : {}) });
    }
  }
  return [...matches.values()];
}

async function readWatch(input: FeedWatchInput, caller: AbortSignal, deps: FeedWatchDependencies): Promise<RoutineJobOutcome> {
  const parsed = parseWebUrl(input.url);
  // The network port is never called for an invalid input.
  if (!parsed) throw new RoutineJobError('FEED_URL', 'Enter a web feed URL.');
  parsed.hash = '';
  const url = parsed.href;
  const signal = AbortSignal.any([caller, AbortSignal.timeout(8_000)]);
  signal.throwIfAborted();
  const response = await deps.fetch({ url, signal });
  // Release unsuccessful responses without waiting for an unresponsive body.
  if (!response.ok) {
    if (response.body) observed({ promise: response.body.cancel() });
    throw new RoutineJobError('FEED_RESPONSE', 'The feed could not be read.');
  }
  const text = await deps.readText({ response, signal }, { maxResponseBytes: 2_000_000, strictUtf8: true });
  signal.throwIfAborted();
  const matches = scopedMatches(url, (deps.parse ?? parseJsonFeed)({ url, text }));
  return { status: 'succeeded', matches };
}

/** Register with the routine host and use delivery.notify = 'new-match' for durable deduplication. */
export function createFeedWatchHandler(deps: FeedWatchDependencies): RoutineJobHandler<FeedWatchInput> {
  return {
    kind: 'feed-watch',
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['url'],
      properties: { url: { type: 'string', minLength: 1, maxLength: 2048 } },
    },
    creationApproval: 'when-agent-created',
    capabilities: () => ({ tools: false }),
    start: ({ input, signal }) => ({ completion: readWatch(input, signal, deps) }),
  };
}
