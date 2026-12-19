import { createReadStream } from 'node:fs';

/** Read a path already resolved by the attachment store, returning at most maxBytes + 1 bytes. */
export async function readResolvedAttachmentBytes(
  { path, maxBytes, signal }: { path: string; maxBytes: number; signal: AbortSignal },
): Promise<Uint8Array> {
  const chunks: Buffer[] = [];
  // The stream end is inclusive. The extra byte lets the caller distinguish an oversized file.
  for await (const chunk of createReadStream(path, { end: maxBytes, signal })) chunks.push(chunk);
  return Buffer.concat(chunks);
}
