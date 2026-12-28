import { expect, test, vi } from 'vitest';
import { createFeedWatchHandler } from '../feed-watch.js';
import { readFetchResponseText } from '@jini-ai/platform/fetch-with-timeout';
import type { RoutineJobContext } from '../handlers.js';
import { selectNewMatches } from '../reported-matches.js';

const feed = {
  version: 'https://jsonfeed.org/version/1.1',
  items: [
    { id: 'one', title: 'First', url: 'https://example.org/first' },
    { id: 'one', title: 'Duplicate' },
    { id: 'two', title: 'Second', url: 'file:///ignored' },
  ],
};
const context = {
  input: { url: 'https://example.org/feed#fragment' },
  signal: new AbortController().signal,
} as RoutineJobContext<{ url: string }>;

test('emits stable source-scoped matches for routine delivery deduplication', async () => {
  const fetch = vi.fn(async () => Response.json(feed));
  const handler = createFeedWatchHandler({ fetch, readText: readFetchResponseText });
  const first = await handler.start(context).completion;
  expect(first.matches).toEqual([
    { key: expect.any(String), title: 'First', url: 'https://example.org/first' },
    { key: expect.any(String), title: 'Second' },
  ]);
  expect(fetch).toHaveBeenCalledWith({ url: 'https://example.org/feed', signal: expect.any(AbortSignal) });
  const again = await handler.start(context).completion;
  const reported = first.matches!.map(({ key }) => key);
  expect(selectNewMatches(again.matches!, reported)).toEqual([]);
  const different = await handler.start({ ...context, input: { url: 'https://example.org/other' } }).completion;
  expect(selectNewMatches(different.matches!, reported)).toHaveLength(2);
});

test('refuses an oversized body before calling the parser', async () => {
  const parse = vi.fn();
  const handler = createFeedWatchHandler({ readText: readFetchResponseText, fetch: async () => new Response('x'.repeat(2_000_001)), parse });
  await expect(handler.start(context).completion).rejects.toThrow();
  expect(parse).not.toHaveBeenCalled();
});
