import { once } from 'node:events';
import { createServer, type RequestListener } from 'node:http';
import { Readable } from 'node:stream';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import express from 'express';
import { expect, test, vi } from 'vitest';
import { captureHtmlResponse } from '../html-response.js';

test('captures Uint8Array writes and decodes explicit string encodings before transforming', async () => {
  const transform = vi.fn(async ({ body }: { body: Buffer }) => Buffer.from(body.toString('utf8') + '!'));
  const response = await request((_req, res) => {
    captureHtmlResponse({ response: res, transform });
    res.writeHead(200, { 'Content-Type': 'text/html', 'X-Kept': 'yes', 'X-Omitted': undefined });
    res.write(new Uint8Array(Buffer.from('<p>')));
    res.end('c3a93c2f703e', 'hex');
  });
  expect(response.body).toBe('<p>é</p>!');
  expect(transform.mock.calls).toEqual([[{ body: Buffer.from('<p>é</p>') }]]);
  expect(response.headers.get('x-kept')).toBe('yes');
  expect(response.headers.get('x-omitted')).toBeNull();
});

test('end(callback) flushes buffered markup and invokes its callback once', async () => {
  const completed = vi.fn();
  const transform = vi.fn(async ({ body }: { body: Buffer }) => Buffer.from(body.toString() + '!'));
  const response = await request((_req, res) => {
    captureHtmlResponse({ response: res, transform });
    res.writeHead(200);
    res.write('<p>buffered</p>');
    res.end(completed);
  });
  expect(response.body).toBe('<p>buffered</p>!');
  expect(completed).toHaveBeenCalledExactlyOnceWith(null);
  expect(transform.mock.calls).toEqual([[{ body: Buffer.from('<p>buffered</p>') }]]);
});

test('an empty end keeps validators and acknowledges the callback without invoking the transform', async () => {
  const completed = vi.fn();
  const transform = vi.fn(async () => Buffer.from('unexpected'));
  const response = await request((_req, res) => {
    captureHtmlResponse({ response: res, transform });
    res.setHeader('Content-Type', 'text/html');
    res.setHeader('ETag', 'empty-original');
    res.end(undefined, completed);
  });
  expect(response.body).toBe('');
  expect(response.headers.get('etag')).toBe('empty-original');
  expect(completed).toHaveBeenCalledExactlyOnceWith(null);
  expect(transform).not.toHaveBeenCalled();
});

test('an encoded HTML response bypasses capture and retains its original validators', async () => {
  const transform = vi.fn(async () => Buffer.from('unexpected'));
  const response = await request((_req, res) => {
    captureHtmlResponse({ response: res, transform });
    res.writeHead(200, { 'Content-Type': 'text/html', 'Content-Encoding': 'identity', ETag: 'encoded-original' });
    res.end('<p>encoded</p>');
  });
  expect(response.body).toBe('<p>encoded</p>');
  expect(response.headers.get('etag')).toBe('encoded-original');
  expect(response.headers.get('content-encoding')).toBe('identity');
  expect(transform).not.toHaveBeenCalled();
});

test('does not end a response destroyed while its HTML transform is completing', async () => {
  const bodies: Buffer[] = [];
  const endCounts: Array<() => number> = [];
  const restores: Array<() => void> = [];
  try {
    await expect(request((_req, res) => {
      const end = vi.spyOn(res, 'end');
      endCounts.push(() => end.mock.calls.length);
      restores.push(() => end.mockRestore());
      captureHtmlResponse({ response: res, transform: async ({ body }) => {
        bodies.push(body);
        res.destroy();
        return Buffer.from('replacement');
      } });
      res.end('<p>original</p>');
    })).rejects.toThrow('fetch failed');
    expect(bodies).toEqual([Buffer.from('<p>original</p>')]);
    expect(endCounts.map(count => count())).toEqual([0]);
  } finally { for (const restore of restores) restore(); }
});

async function request(handler: RequestListener): Promise<{ body: string; headers: Headers }> {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing test address');
  try {
    const response = await fetch(`http://127.0.0.1:${address.port}/`);
    return { body: await response.text(), headers: response.headers };
  } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
}

test('buffers HTML writes, transforms once and preserves write/end callbacks and deferred headers', async () => {
  let writes = 0, ends = 0;
  const transform = vi.fn(async ({ body }: { body: Buffer }) => Buffer.from(body.toString() + '!'));
  const response = await request((_req, res) => {
    captureHtmlResponse({ response: res, transform });
    res.writeHead(201, 'Created', { 'Content-Type': 'text/html', 'Content-Length': '10', ETag: 'old', 'X-Kept': 'yes' });
    res.flushHeaders();
    res.write('<html>', () => { writes++; });
    res.end('body', () => { ends++; });
  });
  expect(response.body).toBe('<html>body!');
  expect(transform).toHaveBeenCalledTimes(1);
  expect(writes).toBe(1); expect(ends).toBe(1);
  expect(response.headers.get('etag')).toBeNull();
  expect(response.headers.get('x-kept')).toBe('yes');
  expect(response.headers.get('content-security-policy')).toBeNull();
});

test('transform failures and oversized end chunks preserve original bytes and validators', async () => {
  for (const overflow of [false, true]) {
    const transform = vi.fn(async ({ body }: { body: Buffer }) => { body.fill('x'); throw new Error('transform unavailable'); });
    let ended = false;
    const response = await request((_req, res) => {
      captureHtmlResponse({ response: res, transform }, { maxBytes: overflow ? 4 : 1024 });
      res.setHeader('Content-Type', 'text/html'); res.setHeader('ETag', 'original');
      res.end('<html>unchanged</html>', () => { ended = true; });
    });
    expect(response.body).toBe('<html>unchanged</html>');
    expect(response.headers.get('etag')).toBe('original');
    expect(ended).toBe(true);
    expect(transform).toHaveBeenCalledTimes(overflow ? 0 : 1);
  }
});

test('piped oversized HTML resumes native backpressure without dropping chunks', async () => {
  const parts = ['<html>', 'a'.repeat(128 * 1024), 'b'.repeat(128 * 1024), '</html>'];
  const transform = vi.fn(async ({ body }: { body: Buffer }) => body);
  const response = await request((_req, res) => {
    captureHtmlResponse({ response: res, transform }, { maxBytes: 16 });
    res.setHeader('Content-Type', 'text/html');
    Readable.from(parts).pipe(res);
  });
  expect(response.body).toBe(parts.join(''));
  expect(transform).not.toHaveBeenCalled();
});

test.each([
  { body: '  <!doctype html><p>draft</p>', expected: 'rendered', transforms: 1 },
  { body: 'literal <p> text', expected: 'literal <p> text', transforms: 0 },
])('sniffs headerless markup without transforming plain text ($transforms transforms)', async ({ body, expected, transforms }) => {
  const transform = vi.fn(async () => Buffer.from('rendered'));
  const response = await request((_req, res) => {
    captureHtmlResponse({ response: res, transform });
    res.end(body);
  });
  expect(response.body).toBe(expected);
  expect(transform).toHaveBeenCalledTimes(transforms);
});

test('sendFile HTML transforms with fresh lengths; binary output stays on native methods', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'html-response-'));
  try {
    await writeFile(path.join(directory, 'page.html'), '<html>file</html>');
    const app = express();
    app.use((_req, res, next) => { captureHtmlResponse({ response: res, transform: async ({ body }) => Buffer.from(body.toString() + ' transformed') }); next(); });
    app.get('/', (_req, res) => res.sendFile(path.join(directory, 'page.html')));
    expect((await request(app)).body).toBe('<html>file</html> transformed');
    const transform = vi.fn(async () => Buffer.from('wrong'));
    const binary = await request((_req, res) => {
      captureHtmlResponse({ response: res, transform });
      res.writeHead(200, ['Content-Type', 'application/octet-stream', 'X-Kept', 'yes']);
      res.flushHeaders(); res.write('original'); res.end(' bytes');
    });
    expect(binary.body).toBe('original bytes'); expect(binary.headers.get('x-kept')).toBe('yes');
    expect(transform).not.toHaveBeenCalled();
  } finally { await rm(directory, { recursive: true, force: true }); }
});
