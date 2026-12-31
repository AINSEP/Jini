/** @file Reads one audio request: bounded before it is buffered, and checked before it is used. */
import { MAX_STREAM_CHUNK_SAMPLES } from "../core/speech-stream-limits.js";

const MAX_BYTES = MAX_STREAM_CHUNK_SAMPLES * Float32Array.BYTES_PER_ELEMENT;

export type AudioBody = { samples: Float32Array } | { status: 400 | 413 };

async function readBytes(body: ReadableStream<Uint8Array>): Promise<Uint8Array | undefined> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BYTES) return undefined;
      chunks.push(value);
    }
  } finally {
    // Stops an oversized upload; after a complete read it does nothing.
    void reader.cancel().catch(() => undefined);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export async function readAudio(request: Request): Promise<AudioBody> {
  if (!request.body) return { status: 400 };
  const bytes = await readBytes(request.body);
  if (!bytes) return { status: 413 };
  if (bytes.byteLength === 0 || bytes.byteLength % Float32Array.BYTES_PER_ELEMENT !== 0) return { status: 400 };
  const samples = new Float32Array(bytes.buffer);
  return samples.every(Number.isFinite) ? { samples } : { status: 400 };
}
