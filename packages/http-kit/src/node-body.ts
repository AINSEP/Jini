import { addAbortListener } from 'node:events';
import type { IncomingMessage } from 'node:http';
import { finished, type Readable } from 'node:stream';

export type BoundedBodyFailure = 'too-large' | 'interrupted' | 'unsupported-type';

export type BoundedBodyResult =
  | { readonly ok: true; readonly bytes: Uint8Array<ArrayBuffer> }
  | { readonly ok: false; readonly cause?: unknown; readonly reason: BoundedBodyFailure };

export interface BoundedBodyOptions {
  readonly maxBytes: number;
  /** If supplied, requires a matching media type, ignoring case and type parameters. */
  readonly contentTypes?: readonly string[];
}

export type BodySource =
  | { kind: 'http'; incoming: IncomingMessage }
  | { kind: 'local'; stream: Readable };

export type ByteBodyResult =
  | { ok: true; bytes: Uint8Array<ArrayBuffer> }
  | { ok: false; cause?: unknown; reason: 'too-large' | 'interrupted' | 'aborted' | 'timeout' | 'invalid-chunk' | 'unsupported-encoding' };

type ByteBodyFailure = Extract<ByteBodyResult, { ok: false }>['reason'];

export interface BoundedBytesOptions {
  maxBytes: number;
  timeoutMs: number;
  /** Keep a caller-owned local stream open when its byte cap is exceeded. */
  leaveOpenOnOverflow?: boolean;
  signal?: AbortSignal;
}

export function assertByteLimit({ maxBytes }: { maxBytes: number }): void {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new RangeError('Body limit must be a non-negative safe integer.');
}

function assertDeadline(timeoutMs: number): void {
  // Node clamps delays outside this range to 1 ms.
  if (!Number.isFinite(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) {
    throw new RangeError('Body timeout must be within the supported timer range.');
  }
}

function acceptsType({ actual, allowed }: { actual: string | undefined; allowed: readonly string[] }): boolean {
  const mediaType = actual?.split(';', 1)[0]?.trim().toLowerCase();
  return allowed.some((candidate) => candidate.toLowerCase() === mediaType);
}

function declaredOverflow(incoming: IncomingMessage, maxBytes: number): boolean {
  return Number(incoming.headers['content-length']) > maxBytes;
}

/** Reads at most the host's byte budget without destroying the socket needed to send a refusal. */
export async function readBoundedBody(
  { incoming }: { readonly incoming: IncomingMessage },
  { maxBytes, contentTypes }: BoundedBodyOptions,
): Promise<BoundedBodyResult> {
  assertByteLimit({ maxBytes });
  if (declaredOverflow(incoming, maxBytes)) return { ok: false, reason: 'too-large' };
  if (contentTypes && !acceptsType({ actual: incoming.headers['content-type'], allowed: contentTypes })) {
    return { ok: false, reason: 'unsupported-type' };
  }
  // Preserve legacy coercion and header policy for existing HTTP callers.
  const result = await collectBody({ stream: incoming, incoming, maxBytes, decodeChunk: legacyChunk });
  if (result.ok || result.reason === 'interrupted') return result as BoundedBodyResult;
  return { ok: false, reason: result.reason === 'too-large' ? 'too-large' : 'interrupted' };
}

function legacyChunk(chunk: unknown): Uint8Array {
  return Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
}

function byteChunk(chunk: unknown): Uint8Array | null {
  return chunk instanceof Uint8Array ? chunk : null;
}

function requestRefusal(incoming: IncomingMessage, maxBytes: number): ByteBodyFailure | undefined {
  if (declaredOverflow(incoming, maxBytes)) return 'too-large';
  const encoding = incoming.headers['content-encoding'];
  // The cap applies to bytes the caller can use directly, without a decompressor.
  if (encoding !== undefined && encoding.trim().toLowerCase() !== 'identity') return 'unsupported-encoding';
}

/** Read a byte-mode stream. On HTTP refusal the host still owns the response and connection. */
export async function readBoundedBytes(
  { source }: { source: BodySource },
  options: BoundedBytesOptions,
): Promise<ByteBodyResult> {
  assertByteLimit(options);
  assertDeadline(options.timeoutMs);
  const incoming = source.kind === 'http' ? source.incoming : undefined;
  const stream = source.kind === 'local' ? source.stream : source.incoming;
  const refusal = options.signal?.aborted ? 'aborted' : incoming && requestRefusal(incoming, options.maxBytes);
  if (refusal) {
    // A pre-aborted local stream is still owned, even though no bytes were read.
    if (!incoming) relinquishFailedRead(stream, incoming);
    return { ok: false, reason: refusal };
  }
  // HTTP always keeps its existing refusal lifecycle, including observation of socket errors.
  const leaveOpenOnOverflow = source.kind === 'local' && options.leaveOpenOnOverflow === true;
  return collectBody({ ...options, stream, incoming, decodeChunk: byteChunk, leaveOpenOnOverflow });
}

function relinquishFailedRead(stream: Readable, incoming: IncomingMessage | undefined): void {
  // Observe async disposal errors until end or close. Only local streams may be destroyed here.
  const dispose = finished(stream, { writable: false }, () => dispose());
  if (!incoming) stream.destroy();
}

interface Collection {
  stream: Readable;
  incoming: IncomingMessage | undefined;
  maxBytes: number;
  timeoutMs?: number;
  leaveOpenOnOverflow?: boolean;
  signal?: AbortSignal;
  decodeChunk(chunk: unknown): Uint8Array | null;
}

function completedBody(chunks: readonly Uint8Array[], size: number, incoming: IncomingMessage | undefined): ByteBodyResult {
  // End of the readable alone does not establish that Node parsed the whole message.
  if (incoming && !incoming.complete) return { ok: false, reason: 'interrupted' };
  // A small Buffer.concat result can expose unrelated slab bytes through its backing buffer.
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, bytes };
}

function collectBody({ stream, incoming, maxBytes, timeoutMs, signal, decodeChunk, leaveOpenOnOverflow }: Collection): Promise<ByteBodyResult> {
  return new Promise((resolve) => {
    const chunks: Uint8Array[] = [];
    let size = 0;
    let settled = false;
    let pendingRead: ReturnType<typeof setImmediate> | undefined;
    const abort = signal && addAbortListener(signal, () => fail('aborted'));
    const timer = timeoutMs === undefined ? undefined : setTimeout(() => fail('timeout'), timeoutMs);

    function settle(result: ByteBodyResult): void {
      // Close, error and abort may all be triggered by the same disconnect.
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearImmediate(pendingRead);
      abort?.[Symbol.dispose]();
      // The caller handles cleanup of a borrowed stream after overflow.
      if (!result.ok && !(result.reason === 'too-large' && leaveOpenOnOverflow)) {
        relinquishFailedRead(stream, incoming);
      }
      stream.off('readable', scheduleRead);
      stream.off('end', end);
      stream.off('error', interrupted);
      stream.off('close', interrupted);
      chunks.length = 0;
      resolve(result);
    }
    function fail(reason: ByteBodyFailure): void {
      settle({ ok: false, reason });
    }
    function interrupted(cause?: unknown): void {
      const failure = { ok: false, reason: 'interrupted' } as const;
      if (cause !== undefined) Object.defineProperty(failure, 'cause', { value: cause });
      settle(failure);
    }
    function end(): void {
      try {
        settle(completedBody(chunks, size, incoming));
      } catch (cause) {
        // The runtime can reject an allocation even when the host cap is a safe integer.
        interrupted(cause);
      }
    }
    function read(): void {
      pendingRead = undefined;
      try {
        const chunk: unknown = stream.read();
        // Null just means the next read must wait for another readable event.
        if (chunk === null) return;
        const bytes = decodeChunk(chunk);
        if (!bytes) return fail('invalid-chunk');
        if (bytes.byteLength > maxBytes - size) return fail('too-large');
        // Empty object-mode chunks must not grow the retained array.
        if (bytes.byteLength !== 0) {
          size += bytes.byteLength;
          chunks.push(new Uint8Array(bytes));
        }
        scheduleRead();
      } catch (cause) {
        // A producer or the legacy conversion may throw synchronously.
        interrupted(cause);
      }
    }
    function scheduleRead(): void {
      // Yield between reads so a busy object-mode producer cannot starve the deadline.
      pendingRead ??= setImmediate(read);
    }

    // The previous collector used iterator({ destroyOnReturn: false }):
    // Unlike for-await on the stream itself, leaving this iterator does not destroy the socket.
    // A host rejecting an unread body should close the connection after replying.
    // Detaching the readable listener also preserves the socket and works during an idle read.
    stream.on('readable', scheduleRead);
    stream.once('end', end);
    stream.once('error', interrupted);
    stream.once('close', interrupted);
    // Events already emitted before ownership was acquired will not be replayed.
    if (stream.errored) return interrupted(stream.errored);
    if (stream.readableEnded) return end();
    if (stream.destroyed) interrupted();
  });
}
