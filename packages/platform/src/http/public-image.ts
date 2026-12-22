/** Fetches a public image by address and returns it checked, for hosts that must place a remote picture in a document. */
import { hasGifSignature, hasJpegSignature, hasPngSignature, hasWebpSignature } from '@jini-ai/core/primitives';
import type { GuardedHttpRequired } from '@jini-ai/core/contracts/runtime';
import type { HttpResponse } from '@jini-ai/core/primitives';
import { FetchTimeoutError } from '../fetch-with-timeout.js';
import { createHttpClient } from './guarded/client.js';
import { EgressRefusedError } from './guarded/errors.js';
import { createNodeGuardedHttpPorts } from './guarded/node-ports.js';

export type PublicImageType = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';

export interface PublicImage {
  readonly bytes: Uint8Array;
  /** Read from the first bytes; the server's Content-Type is ignored. */
  readonly contentType: PublicImageType;
  readonly dataUrl: string;
}

export type PublicImageErrorCode =
  | 'invalid-address' | 'not-https' | 'credentials-in-address' | 'address-refused'
  | 'too-large' | 'timed-out' | 'http-status' | 'unsupported-type' | 'unreachable';

/** `message` is a plain sentence that may be shown to a person; it never names a private IP address. */
export class PublicImageError extends Error {
  readonly code: PublicImageErrorCode;
  constructor({ code, message }: { code: PublicImageErrorCode; message: string }, { cause }: { cause?: unknown } = {}) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'PublicImageError';
    this.code = code;
  }
}

export interface FetchPublicImageOptions {
  /** Default 2,000,000 bytes, counted after decompression. */
  maxBytes?: number;
  /** Covers DNS, every redirect and the body. Default 10 seconds. */
  timeoutMs?: number;
  signal?: AbortSignal;
  userAgent?: string;
  /** Replaces the native DNS, clock or transport, for example with a stricter resolver. */
  ports?: Partial<Pick<GuardedHttpRequired, 'dns' | 'clock' | 'transport'>>;
}

const SIGNATURES = [
  ['image/png', hasPngSignature], ['image/jpeg', hasJpegSignature],
  ['image/gif', hasGifSignature], ['image/webp', hasWebpSignature],
] as const;

function parseAddress(address: string): URL {
  const url = URL.canParse(address) ? new URL(address) : undefined;
  if (!url) throw new PublicImageError({ code: 'invalid-address', message: 'That is not a complete web address.' });
  if (url.protocol !== 'https:') throw new PublicImageError({ code: 'not-https', message: 'The image address must start with https://.' });
  if (url.username || url.password) {
    throw new PublicImageError({ code: 'credentials-in-address', message: 'The image address must not contain a user name or password.' });
  }
  return url;
}

function requestFailure(error: unknown): PublicImageError {
  if (error instanceof EgressRefusedError) {
    return new PublicImageError({ code: 'address-refused', message: `That image address is not allowed: ${error.callerSafeMessage}.` }, { cause: error });
  }
  if (error instanceof FetchTimeoutError) {
    return new PublicImageError({ code: 'timed-out', message: 'The image took too long to download.' }, { cause: error });
  }
  const detail = error instanceof Error ? error.message : String(error);
  return new PublicImageError({ code: 'unreachable', message: `The image could not be downloaded: ${detail}` }, { cause: error });
}

function checkedImage(response: HttpResponse, maxBytes: number): PublicImage {
  if (response.status < 200 || response.status >= 300) {
    throw new PublicImageError({ code: 'http-status', message: `The image server answered with HTTP ${response.status}.` });
  }
  // A cut-off file can still start like an image, so size is judged first.
  if (response.bodyBytesTruncated === true) {
    throw new PublicImageError({ code: 'too-large', message: `The image is larger than the ${maxBytes} byte limit.` });
  }
  const bytes = response.bodyBytes ?? new Uint8Array();
  const contentType = SIGNATURES.find(([, matches]) => matches({ body: bytes }))?.[0];
  if (!contentType) throw new PublicImageError({ code: 'unsupported-type', message: 'That address did not return a PNG, JPEG, GIF or WebP image.' });
  return { bytes, contentType, dataUrl: `data:${contentType};base64,${Buffer.from(bytes).toString('base64')}` };
}

/**
 * Downloads an image over https. Every redirect hop is checked again, and the connection is made only
 * to an address that was checked as public, so a name that resolves to a private address is refused.
 * @throws PublicImageError for every refusal; the caller's own abort reason if `signal` aborts.
 */
export async function fetchPublicImage(
  { url }: { url: string },
  { maxBytes = 2_000_000, timeoutMs = 10_000, signal, userAgent = 'jini-public-image', ports = {} }: FetchPublicImageOptions = {},
): Promise<PublicImage> {
  const target = parseAddress(url);
  const client = createHttpClient({
    ...createNodeGuardedHttpPorts({}), ...ports, userAgent,
    policy: {
      allowedSchemes: ['https'], denyPrivateAddresses: true, devHostAllowlist: [], maxRedirects: 3,
      connectTimeoutMs: timeoutMs, maxResponseBytes: maxBytes, maxDecompressedBytes: maxBytes,
    },
  });
  let response: HttpResponse;
  try {
    response = await client.send({ request: {
      method: 'GET', url: target.href, headers: { Accept: SIGNATURES.map(([type]) => type).join(', ') },
      bodyAs: 'bytes', timeoutMs, totalDeadlineMs: timeoutMs, maxResponseBytes: maxBytes, ...(signal ? { signal } : {}),
    } });
  } catch (error) {
    signal?.throwIfAborted();
    throw requestFailure(error);
  }
  return checkedImage(response, maxBytes);
}
