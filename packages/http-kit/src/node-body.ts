import type { IncomingMessage } from 'node:http';
import { orFallback } from '@jini-ai/core/errors/idioms';

export type BoundedBodyFailure = 'too-large' | 'interrupted' | 'unsupported-type';

export type BoundedBodyResult =
  | { readonly ok: true; readonly bytes: Uint8Array<ArrayBuffer> }
  | { readonly ok: false; readonly reason: BoundedBodyFailure };

export interface BoundedBodyOptions {
  readonly maxBytes: number;
  /** If supplied, requires a matching media type, ignoring case and type parameters. */
  readonly contentTypes?: readonly string[];
}

export function assertByteLimit({ maxBytes }: { maxBytes: number }): void {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new RangeError('Body limit must be a non-negative safe integer.');
}

function acceptsType({ actual, allowed }: { actual: string | undefined; allowed: readonly string[] }): boolean {
  const mediaType = actual?.split(';', 1)[0]?.trim().toLowerCase();
  return allowed.some((candidate) => candidate.toLowerCase() === mediaType);
}

/** Reads at most the host's byte budget without destroying the socket needed to send a refusal. */
export async function readBoundedBody(
  { incoming }: { readonly incoming: IncomingMessage },
  { maxBytes, contentTypes }: BoundedBodyOptions,
): Promise<BoundedBodyResult> {
  assertByteLimit({ maxBytes });
  if (Number(incoming.headers['content-length']) > maxBytes) return { ok: false, reason: 'too-large' };
  if (contentTypes && !acceptsType({ actual: incoming.headers['content-type'], allowed: contentTypes })) {
    return { ok: false, reason: 'unsupported-type' };
  }
  return orFallback<BoundedBodyResult>({
    work: () => collectBody({ incoming, maxBytes }),
    fallback: { ok: false, reason: 'interrupted' },
    step: 'Read bounded request body',
  });
}

async function collectBody({ incoming, maxBytes }: { incoming: IncomingMessage; maxBytes: number }): Promise<BoundedBodyResult> {
  const chunks: Buffer[] = [];
  let size = 0;
  // Unlike for-await on the stream itself, leaving this iterator does not destroy the socket.
  // A host rejecting an unread body should close the connection after replying.
  for await (const chunk of incoming.iterator({ destroyOnReturn: false })) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += bytes.byteLength;
    if (size > maxBytes) return { ok: false, reason: 'too-large' };
    chunks.push(bytes);
  }
  if (!incoming.complete) return { ok: false, reason: 'interrupted' };
  // A small Buffer.concat result can expose unrelated slab bytes through its backing buffer.
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, bytes };
}
