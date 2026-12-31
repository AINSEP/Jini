import { mkdtemp, open, rm, truncate, writeFile, appendFile, type FileHandle } from 'node:fs/promises';
import { createServer, get, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { sendFileResponse } from '../node-bridge.js';

const sandboxCsp = "sandbox; default-src 'none'";
let directory: string;
let path: string;
let server: Server | undefined;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'http-kit-file-'));
  path = join(directory, 'payload');
  await writeFile(path, '0123456789');
});
afterEach(async () => {
  if (server) {
    const active = server;
    server = undefined;
    await new Promise<void>((resolve) => {
      active.close(() => resolve());
      active.closeAllConnections();
    });
  }
  await rm(directory, { recursive: true, force: true });
});

async function serve(file: FileHandle, options?: Parameters<typeof sendFileResponse>[1],
  headers: Partial<Pick<Parameters<typeof sendFileResponse>[0], 'contentType' | 'contentSecurityPolicy' | 'disposition' | 'admittedByteLength'>> = {}) {
  const close = vi.spyOn(file, 'close');
  let complete!: (result: { error: unknown; sent: boolean }) => void;
  const completed = new Promise<{ error: unknown; sent: boolean }>((resolve) => { complete = resolve; });
  const host = createServer(async (request, response) => {
    try {
      await sendFileResponse({
        request, response, file, contentType: 'image/svg+xml',
        contentSecurityPolicy: sandboxCsp, disposition: 'attachment', ...headers,
      }, options);
      complete({ error: undefined, sent: response.headersSent });
    } catch (error) {
      complete({ error, sent: response.headersSent });
      if (!response.headersSent && !response.destroyed) response.writeHead(500).end();
    }
  });
  server = host;
  await new Promise<void>((resolve) => host.listen(0, '127.0.0.1', resolve));

  return {
    url: `http://127.0.0.1:${(host.address() as AddressInfo).port}`,
    async finished() {
      const result = await completed;
      expect(close).toHaveBeenCalledTimes(1);
      expect(file.fd).toBe(-1);
      return result;
    },
  };
}

it.each([
  { range: 'bytes=-3', selected: 'bytes 7-9/10', body: '789' },
  { range: 'bytes=6-', selected: 'bytes 6-9/10', body: '6789' },
  { range: 'bytes=2-40', selected: 'bytes 2-9/10', body: '23456789' },
  { range: 'bytes=0-0', selected: 'bytes 0-0/10', body: '0' },
])('sends an inclusive 206 for $range', async ({ range, selected, body }) => {
  const { url, finished } = await serve(await open(path, 'r'));
  const response = await fetch(url, { headers: { range } });
  expect(response.status).toBe(206);
  expect(response.headers.get('content-range')).toBe(selected);
  expect(response.headers.get('content-length')).toBe(String(body.length));
  expect(response.headers.get('content-type')).toBe('image/svg+xml');
  expect(response.headers.get('content-security-policy')).toBe(sandboxCsp);
  expect(response.headers.get('content-disposition')).toBe('attachment');
  expect(response.headers.get('x-content-type-options')).toBe('nosniff');
  expect(response.headers.get('accept-ranges')).toBe('bytes');
  expect(await response.text()).toBe(body);
  expect(await finished()).toEqual({ error: undefined, sent: true });
});

it('ignores multipart by default', async () => {
  const { url, finished } = await serve(await open(path, 'r'), undefined, { disposition: 'inline' });
  const response = await fetch(url, { headers: { range: 'bytes=0-0,4-4' } });
  expect(response.status).toBe(200);
  expect(response.headers.get('content-range')).toBeNull();
  expect(response.headers.get('content-disposition')).toBe('inline');
  expect(response.headers.get('content-length')).toBe('10');
  expect(await response.text()).toBe('0123456789');
  expect((await finished()).error).toBeUndefined();
});

it.each(['bytes=0-0,4-4', 'bytes=99-', ''])('rejects a supplied invalid or unsatisfiable range %j', async (range) => {
  const { url, finished } = await serve(await open(path, 'r'), { invalidRange: 'reject' });
  const response = await fetch(url, { headers: { range } });
  expect(response.status).toBe(416);
  expect(response.headers.get('content-range')).toBe('bytes */10');
  expect(response.headers.get('content-length')).toBe('0');
  expect(response.headers.get('accept-ranges')).toBe('bytes');
  expect(response.headers.get('content-security-policy')).toBe(sandboxCsp);
  expect(await response.text()).toBe('');
  expect((await finished()).error).toBeUndefined();
});

it.each([
  { range: undefined, status: 200, selected: null, length: '0' },
  { range: 'bytes=-1', status: 416, selected: 'bytes */0', length: '0' },
])('sends $status for an empty file with Range $range', async ({ range, status, selected, length }) => {
  await truncate(path, 0);
  const { url, finished } = await serve(await open(path, 'r'), { invalidRange: 'reject' });
  const response = await fetch(url, { headers: range === undefined ? {} : { range } });
  expect(response.status).toBe(status);
  expect(response.headers.get('content-range')).toBe(selected);
  expect(response.headers.get('content-length')).toBe(length);
  expect(await response.text()).toBe('');
  expect((await finished()).error).toBeUndefined();
});

it.each([
  { range: undefined, status: 200, selected: null, length: '10' },
  { range: 'bytes=1-2', status: 206, selected: 'bytes 1-2/10', length: '2' },
  { range: 'bytes=99-', status: 416, selected: 'bytes */10', length: '0' },
])('returns HEAD $status and the corresponding GET headers', async ({ range, status, selected, length }) => {
  const file = await open(path, 'r');
  const stat = file.stat.bind(file);
  // Make a read after stat hit EOF, while still returning metadata from the real descriptor.
  vi.spyOn(file, 'stat').mockImplementationOnce(async () => {
    const result = await stat();
    await truncate(path, 0);
    return result;
  });
  const { url, finished } = await serve(file);
  const response = await fetch(url, { method: 'HEAD', headers: range === undefined ? {} : { range } });
  expect(response.status).toBe(status);
  expect(response.headers.get('content-range')).toBe(selected);
  expect(response.headers.get('content-length')).toBe(length);
  expect(await response.text()).toBe('');
  expect((await finished()).error).toBeUndefined();
});

it('answers unsupported methods with Allow and closes the admitted file', async () => {
  const { url, finished } = await serve(await open(path, 'r'));
  const response = await fetch(url, { method: 'POST' });
  expect(response.status).toBe(405);
  expect(response.headers.get('allow')).toBe('GET, HEAD');
  expect(await response.text()).toBe('');
  expect((await finished()).error).toBeUndefined();
});

it.each([
  { contentType: 'text/plain\r\nx-injected: yes' },
  { contentSecurityPolicy: 'sandbox\t' },
  { contentSecurityPolicy: '   ' },
])('rejects an invalid trusted header %j before sending headers', async (headers) => {
  const { url, finished } = await serve(await open(path, 'r'), undefined, headers);
  const response = await fetch(url);
  expect(response.status).toBe(500);
  expect(response.headers.get('x-injected')).toBeNull();
  const result = await finished();
  expect(result.sent).toBe(false);
  expect(result.error).toBeInstanceOf(TypeError);
});

it('refuses a directory descriptor before sending headers', async () => {
  const { url, finished } = await serve(await open(directory, 'r'));
  const response = await fetch(url);
  expect(response.status).toBe(500);
  const result = await finished();
  expect(result.sent).toBe(false);
  expect(result.error).toBeInstanceOf(TypeError);
});

it('bounds a full response to the stat size even when the descriptor grows', async () => {
  const file = await open(path, 'r');
  const stat = file.stat.bind(file);
  vi.spyOn(file, 'stat').mockImplementationOnce(async () => {
    const result = await stat();
    await appendFile(path, 'extra');
    return result;
  });
  const { url, finished } = await serve(file);
  const response = await fetch(url);
  expect(response.status).toBe(200);
  expect(response.headers.get('content-length')).toBe('10');
  expect(await response.text()).toBe('0123456789');
  expect((await finished()).error).toBeUndefined();
});

it('fails on truncation after stat and interrupts the original response', async () => {
  const file = await open(path, 'r');
  const stat = file.stat.bind(file);
  vi.spyOn(file, 'stat').mockImplementationOnce(async () => {
    const result = await stat();
    await truncate(path, 3);
    return result;
  });
  const { url, finished } = await serve(file);
  const response = await fetch(url);
  expect(response.status).toBe(200);
  expect(response.headers.get('content-length')).toBe('10');
  await expect(response.text()).rejects.toThrow();
  const result = await finished();
  expect(result.sent).toBe(true);
  expect(result.error).toEqual(new Error('Premature EOF while sending file'));
});

it.each([
  { mode: 'disconnect', code: /^(ERR_STREAM_PREMATURE_CLOSE|ABORT_ERR)$/ },
  { mode: 'abort signal', code: /^ABORT_ERR$/ },
])('interrupts the pipeline and closes the descriptor on $mode', async ({ mode, code }) => {
  const size = 32 * 1024 * 1024;
  await truncate(path, size);
  const controller = new AbortController();
  const { url, finished } = await serve(await open(path, 'r'), { signal: controller.signal });
  const received = await new Promise<{ status: number | undefined; complete: boolean; bytes: number }>((resolve, reject) => {
    const client = get(url, (response) => {
      let bytes = 0;
      response.on('data', (chunk: Buffer) => { bytes += chunk.length; });
      // Node can emit an error on the message before close. The close snapshot below checks
      // whether the client received a complete HTTP message regardless of that ordering.
      response.on('error', (error: NodeJS.ErrnoException) => {
        if (error.code !== 'ECONNRESET') reject(error);
      });
      response.once('close', () => resolve({ status: response.statusCode, complete: response.complete, bytes }));
      response.once('data', () => {
        if (mode === 'disconnect') response.destroy();
        else controller.abort();
      });
    });
    client.once('error', reject);
  });
  expect(received.status).toBe(200);
  expect(received.complete).toBe(false);
  expect(received.bytes).toBeGreaterThan(0);
  expect(received.bytes).toBeLessThan(size);
  const result = await finished();
  expect(result.sent).toBe(true);
  // On peer disconnect either the response stream's premature-close handler or the
  // response lifetime's abort signal can reach pipeline first.
  expect(result.error).toMatchObject({ code: expect.stringMatching(code) });
});

it('closes the file on a pre-aborted signal before sending headers', async () => {
  const reason = new Error('host stopped');
  const { url, finished } = await serve(await open(path, 'r'), { signal: AbortSignal.abort(reason) });
  const response = await fetch(url);
  expect(response.status).toBe(500);
  expect(await finished()).toEqual({ error: reason, sent: false });
});

it('bounds the response to the admitted length and preserves CSP without a disposition', async () => {
  const { url, finished } = await serve(await open(path, 'r'), undefined, { admittedByteLength: 5, disposition: undefined });
  const response = await fetch(url, { headers: { range: 'bytes=2-' } });
  expect(response.status).toBe(206);
  expect(response.headers.get('content-range')).toBe('bytes 2-4/5');
  expect(response.headers.get('content-security-policy')).toBe(sandboxCsp);
  expect(response.headers.get('content-disposition')).toBeNull();
  expect(await response.text()).toBe('234');
  expect(await finished()).toEqual({ error: undefined, sent: true });
});

it('uses custom 416 headers while preserving the admitted length and empty body', async () => {
  const { url, finished } = await serve(await open(path, 'r'), {
    rangeRefusalHeaders: { 'Cache-Control': 'no-store', 'Content-Length': 99 },
  }, { admittedByteLength: 5 });
  const response = await fetch(url, { headers: { range: 'bytes=5-' } });
  expect(response.status).toBe(416);
  expect(response.headers.get('content-range')).toBe('bytes */5');
  expect(response.headers.get('content-length')).toBe('0');
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(response.headers.get('content-disposition')).toBeNull();
  expect(await response.text()).toBe('');
  expect(await finished()).toEqual({ error: undefined, sent: true });
});

it('serves a precompressed hashed asset with private caching and closes both handles', async () => {
  const original = await open(path, 'r');
  const compressedPath = join(directory, 'payload.gz');
  await writeFile(compressedPath, gzipSync('0123456789'));
  const compressed = await open(compressedPath, 'r');
  const openCompressed = vi.fn(async () => compressed);
  const { url, finished } = await serve(original, { builtAsset: { contentHashed: true, openCompressed } });
  const response = await fetch(url, { headers: { 'accept-encoding': 'br;q=0, gzip' } });
  expect(response.headers.get('cache-control')).toBe('private, max-age=31536000, immutable');
  expect(response.headers.get('content-encoding')).toBe('gzip');
  expect(response.headers.get('vary')).toBe('Accept-Encoding');
  expect(await response.text()).toBe('0123456789');
  expect((await finished()).error).toBeUndefined();
  expect(openCompressed).toHaveBeenCalledExactlyOnceWith('gzip');
  expect(compressed.fd).toBe(-1);
});

it.each([
  { contentHashed: true, contentType: 'text/html; charset=utf-8' },
  { contentHashed: false, contentType: 'text/javascript' },
])('keeps $contentType uncached with contentHashed=$contentHashed', async ({ contentHashed, contentType }) => {
  const { url, finished } = await serve(await open(path, 'r'), { builtAsset: { contentHashed } }, { contentType });
  const response = await fetch(url);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(await response.text()).toBe('0123456789');
  expect((await finished()).error).toBeUndefined();
});

it('does not cache a rejected range as an immutable asset', async () => {
  const { url, finished } = await serve(await open(path, 'r'), { builtAsset: { contentHashed: true }, invalidRange: 'reject' });
  const response = await fetch(url, { headers: { range: 'bytes=20-' } });
  expect(response.status).toBe(416);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect((await finished()).error).toBeUndefined();
});

it.each(['identity;q=0, gzip', '*;q=0'])('rejects unavailable representations for %s', async accept => {
  const { url, finished } = await serve(await open(path, 'r'), { builtAsset: { openCompressed: async () => undefined } });
  const response = await fetch(url, { headers: { 'accept-encoding': accept } });
  expect(response.status).toBe(406);
  expect(response.headers.get('vary')).toBe('Accept-Encoding');
  expect(await response.text()).toBe('');
  expect((await finished()).error).toBeUndefined();
});

it('respects a higher explicit preference for identity', async () => {
  const openCompressed = vi.fn(async () => undefined);
  const { url, finished } = await serve(await open(path, 'r'), { builtAsset: { openCompressed } });
  const response = await fetch(url, { headers: { 'accept-encoding': 'identity, gzip;q=0.5' } });
  expect(await response.text()).toBe('0123456789');
  expect(openCompressed).not.toHaveBeenCalled();
  expect((await finished()).error).toBeUndefined();
});

it.each([
  { name: 'main-AbCd0123.js', accept: 'gzip', cache: 'private, max-age=31536000, immutable', encoding: 'gzip' },
  { name: 'index.html', accept: 'gzip;q=0', cache: 'no-store', encoding: null },
  { name: 'index.html', accept: 'gzip', cache: 'no-store', encoding: 'gzip' },
])('serves built file $name with negotiated compression and cache policy', async ({ name, accept, cache, encoding }) => {
  const compressedPath = join(directory, 'compressed');
  await writeFile(compressedPath, gzipSync('0123456789'));
  const openCompressed = vi.fn(async () => open(compressedPath, 'r'));
  const { url, finished } = await serve(await open(path, 'r'), { builtFile: { name, contentHash: 'AbCd0123', openCompressed } });
  const response = await fetch(url, { headers: { 'accept-encoding': accept } });

  expect(response.headers.get('cache-control')).toBe(cache);
  expect(response.headers.get('vary')).toBe('Accept-Encoding');
  expect(response.headers.get('content-encoding')).toBe(encoding);
  expect(await response.text()).toBe('0123456789');
  expect(openCompressed).toHaveBeenCalledTimes(encoding === null ? 0 : 1);
  expect((await finished()).error).toBeUndefined();
});

it('keeps the index document out of built asset negotiation', async () => {
  const openCompressed = vi.fn(async () => undefined);
  const { url, finished } = await serve(await open(path, 'r'), { builtFile: { name: 'index.html', openCompressed } },
    { contentType: 'text/html; charset=utf-8', disposition: 'inline' });
  const headers = await new Promise<import('node:http').IncomingHttpHeaders>((resolve, reject) => {
    get(url, { headers: { 'accept-encoding': 'br, gzip' } }, response => {
      response.resume();
      response.on('end', () => resolve(response.headers));
    }).on('error', reject);
  });
  expect((await finished()).error).toBeUndefined();
  expect(headers['cache-control']).toBe('no-store');
  expect.soft(headers.vary).toBeUndefined();
  expect(openCompressed).not.toHaveBeenCalled();
});
