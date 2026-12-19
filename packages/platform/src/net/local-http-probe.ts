import { X509Certificate } from 'node:crypto';
import { get as httpGet, type IncomingMessage } from 'node:http';
import { get as httpsGet } from 'node:https';
import { isLoopbackHostname } from '@jini-ai/core/net';

type ResponsePredicate = { maxBytes: number; matches: (body: Buffer) => boolean };

function matchResponse(response: IncomingMessage, predicate: ResponsePredicate, resolve: (matches: boolean) => void): void {
  const chunks: Buffer[] = [];
  let bytes = 0;
  response.once('error', () => resolve(false));
  response.once('end', () => {
    try {
      resolve(predicate.matches(Buffer.concat(chunks, bytes)));
    } catch {
      // A matcher failure is a failed readiness check.
      resolve(false);
    }
  });
  response.on('data', (chunk: Buffer) => {
    bytes += chunk.length;
    // Stop reading before retaining any bytes beyond the configured limit.
    if (bytes > predicate.maxBytes) {
      response.destroy();
      resolve(false);
      return;
    }
    chunks.push(chunk);
  });
}

function validatePredicate(predicate: ResponsePredicate | undefined): void {
  // Reject invalid limits up front so a streaming response always has a finite bound.
  if (predicate && (!Number.isSafeInteger(predicate.maxBytes) || predicate.maxBytes < 0)) {
    throw new RangeError('responsePredicate.maxBytes must be a non-negative safe integer');
  }
}

/**
 * Probe a loopback service once, accepting only HTTP 200 without following redirects.
 * @param required Absolute HTTP(S) URL. Non-loopback targets are refused before connecting.
 * @param options Optional expected leaf PEM, TLS server name and request deadline (default 1500ms).
 *   An optional response predicate reads up to its byte limit within the same deadline.
 * @returns True for a verified 200 whose body matches when a predicate is configured.
 * @throws For malformed URLs, certificate PEM or invalid timeout values (configuration errors).
 * @complexity O(c) time/space for c certificate bytes; one bounded network request.
 */
export function probeLoopbackHttp(
  { url }: { url: string },
  { certificate, servername, timeoutMs = 1500, responsePredicate }: { certificate?: string | Buffer | undefined; servername?: string | undefined; timeoutMs?: number; responsePredicate?: ResponsePredicate } = {},
): Promise<boolean> {
  validatePredicate(responsePredicate);
  const target = new URL(url);
  if (!isLoopbackHostname({ hostname: target.hostname })) return Promise.resolve(false);
  if (target.protocol !== 'http:' && target.protocol !== 'https:') return Promise.resolve(false);
  const hostname = target.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  // Only the configured leaf is a trust anchor, never an issuer bundled after it.
  // Partial-chain trust permits mkcert leaves without installing their CA into this Node process.
  const trust = certificate === undefined ? {} : { ca: new X509Certificate(certificate).toString(), allowPartialTrustChain: true };
  const options = {
    agent: false as const, signal: AbortSignal.timeout(timeoutMs), rejectUnauthorized: true,
    // Do not let a hosts-file/DNS override turn the localhost exception into remote trust.
    hostname: hostname.replace(/^localhost$/, '127.0.0.1'),
    servername: servername ?? (hostname === 'localhost' ? 'localhost' : undefined),
    ...trust,
  };
  return new Promise(resolve => {
    const receive = (response: IncomingMessage) => {
      // Keep the original status-only behavior and skip reading rejected bodies.
      if (response.statusCode === 200 && responsePredicate) {
        matchResponse(response, responsePredicate, resolve);
        return;
      }
      response.resume();
      resolve(response.statusCode === 200);
    };
    const get = target.protocol === 'https:' ? httpsGet : httpGet;
    get(target, options, receive).once('error', () => resolve(false));
  });
}
