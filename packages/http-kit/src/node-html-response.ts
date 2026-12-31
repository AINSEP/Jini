import type { IncomingMessage, ServerResponse } from 'node:http';
import { promisify } from 'node:util';
import { brotliCompress, constants, gzip } from 'node:zlib';
import { type AssetEncoding, encodingPreferences, preferredAssetEncodings, varyAcceptEncoding } from './node-encoding.js';

const brotli = promisify(brotliCompress);
const gzipBytes = promisify(gzip);

/** Send generated HTML without storing it. Negotiate the same representation for GET and HEAD. */
export async function sendHtmlResponse(
  { request, response, html }: { request: IncomingMessage; response: ServerResponse; html: string | Uint8Array },
  _optional: Record<string, never> = {},
): Promise<void> {
  const bytes = Buffer.from(html);
  const preferences = encodingPreferences(request.headers['accept-encoding'] ?? '');
  const encoding = bytes.length >= 1024 || preferences.identity === 0 ? preferredAssetEncodings(preferences)[0] : undefined;
  response.setHeader('Vary', varyAcceptEncoding(response));
  response.setHeader('Cache-Control', 'no-store');
  response.removeHeader('Content-Encoding');
  if (!encoding && preferences.identity === 0) {
    response.writeHead(406, { 'Content-Length': 0 }).end();
    return;
  }
  const body = await encodeHtml(bytes, encoding);
  if (encoding) response.setHeader('Content-Encoding', encoding);
  response.setHeader('Content-Type', 'text/html; charset=utf-8');
  response.setHeader('Content-Length', body.length);
  if (request.method === 'HEAD') response.end();
  else response.end(body);
}

async function encodeHtml(bytes: Buffer, encoding: AssetEncoding | undefined) {
  return encoding === 'br'
    ? await brotli(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } })
    : encoding === 'gzip' ? await gzipBytes(bytes) : bytes;
}
