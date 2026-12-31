import { ServerResponse, type IncomingMessage } from 'node:http';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { expect, it, vi } from 'vitest';
import { sendHtmlResponse } from '../node-bridge.js';

const large = '<main>世界</main>'.repeat(200);
it.each([
  ['gzip, br', large, 'br'],
  ['gzip;q=1, br;q=0.5', large, 'gzip'],
  ['br;q=0, gzip;q=0', large, undefined],
  ['identity;q=1, gzip;q=0.2', large, undefined],
  ['', large, undefined],
  ['br', 'small', undefined],
  ['identity;q=0, gzip', 'small', 'gzip'],
] as const)('negotiates %s for HTML', async (accept, html, encoding) => {
  const request = { headers: { 'accept-encoding': accept } } as IncomingMessage;
  const response = new ServerResponse(request);
  const end = vi.spyOn(response, 'end').mockReturnValue(response);
  response.setHeader('Vary', 'Origin');
  await sendHtmlResponse({ request, response, html });
  expect(response.getHeader('cache-control')).toBe('no-store');
  expect(response.getHeader('vary')).toBe('Origin, Accept-Encoding');
  expect(response.getHeader('content-encoding')).toBe(encoding);
  const body = end.mock.calls[0]![0] as unknown as Buffer;
  expect(Number(response.getHeader('content-length'))).toBe(body.length);
  const decoded = encoding === 'br' ? brotliDecompressSync(body) : encoding ? gunzipSync(body) : body;
  expect(decoded.toString()).toBe(html);
});

it.each(['*', 'Origin, accept-encoding'])('preserves Vary %s and sends headers only on HEAD', async vary => {
  const request = { method: 'HEAD', headers: { 'accept-encoding': 'gzip' } } as IncomingMessage;
  const response = new ServerResponse(request);
  const end = vi.spyOn(response, 'end').mockReturnValue(response);
  response.setHeader('Vary', vary);
  await sendHtmlResponse({ request, response, html: large });
  expect(response.getHeader('vary')).toBe(vary);
  expect(response.getHeader('content-encoding')).toBe('gzip');
  expect(end).toHaveBeenCalledWith();
});
