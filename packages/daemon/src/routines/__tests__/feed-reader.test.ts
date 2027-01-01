import { it, expect, vi } from 'vitest';
import type { HttpClientPort } from '@jini-ai/core/primitives';
import { createFeedReader, parseSyndicationFeed } from '../feed-watch.js';
import type { RoutineJobContext } from '../handlers.js';

const url = 'https://example.org/feed';
const signal = new AbortController().signal;

it('revalidates a scoped RSS snapshot through the guarded port and shares it with routines', async () => {
  const bodyText = '<rss><channel><item><guid>x</guid><title><![CDATA[A]]></title></item><item><guid>x</guid></item></channel></rss>';
  const send = vi.fn<HttpClientPort['send']>()
    .mockResolvedValueOnce({ status: 200, bodyText, headers: { etag: '"x"', 'last-modified': 'date' } })
    .mockResolvedValueOnce({ status: 304, bodyText: '', headers: {} });
  const reader = createFeedReader({ send });
  const first = await reader.read(url, signal);
  expect(first.matches).toEqual([{ key: expect.any(String), title: 'A' }]);
  const context = { input: { url }, signal } as RoutineJobContext<{ url: string }>;
  expect(await reader.watch.start(context).completion).toEqual(first);
  expect(send.mock.calls[1]?.[0].request.headers).toEqual({ 'if-none-match': '"x"', 'if-modified-since': 'date' });
});

it('reads Atom alternate links and JSON Feed and rejects malformed XML', () => {
  const text = '<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>x</id><link href="/article"/><title>A &amp; B</title></entry></feed>';
  expect(parseSyndicationFeed({ url, text })).toEqual([{ key: 'x', title: 'A & B', url: 'https://example.org/article' }]);
  const json = JSON.stringify({ version: 'https://jsonfeed.org/version/1', items: [{ id: 'y' }] });
  expect(parseSyndicationFeed({ url, text: json })[0]?.key).toBe('y');
  expect(() => parseSyndicationFeed({ url, text: '<rss>' })).toThrow();
});

it('rejects incomplete, oversized and malformed bytes before parsing a feed', async () => {
  const parse = vi.fn(() => []);
  const send = vi.fn<HttpClientPort['send']>();
  const reader = createFeedReader({ send }, parse);
  for (const body of [
    { bodyText: '{}', bodyTruncated: true },
    { bodyText: '{}', bodyBytes: Buffer.from('{}'), bodyBytesTruncated: true },
    { bodyText: 'é'.repeat(1_000_001) },
    { bodyText: '{}', bodyBytes: Buffer.from([0xff]) },
  ]) {
    send.mockResolvedValueOnce({ status: 200, headers: {}, ...body });
    await expect(reader.read(url, signal)).rejects.toThrow();
  }
  expect(send).toHaveBeenCalledWith({ request: expect.objectContaining({
    method: 'GET', url, maxResponseBytes: 2_000_000, timeoutMs: 8000,
  }) }, { redirect: 'error' });
  expect(parse).not.toHaveBeenCalled();
});
