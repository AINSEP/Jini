import { utf8ByteLength } from './capture.js';

// Prefer inline encoded bytes and accept only valid saved byte counts.
export function traceImageBytes(block: { data?: unknown; byteLength?: unknown }): number {
  if (typeof block.data === 'string') return utf8ByteLength({ text: block.data });
  if (typeof block.byteLength === 'number' && Number.isSafeInteger(block.byteLength) && block.byteLength >= 0) {
    return block.byteLength;
  }
  return 0;
}

/** Images a tool result carried, and the encoded inline or saved image bytes. Unknown shapes are
 * ignored: `media` crosses the wire as `unknown` and a trace must not fail on a malformed block. */
export function mediaSummary({ media }: { media: unknown }): { imageCount: number; imageBytes: number } | undefined {
  if (!Array.isArray(media)) return undefined;
  let imageCount = 0;
  let imageBytes = 0;
  for (const item of media) {
    if (item === null || typeof item !== 'object') continue;
    const block = item as { type?: unknown; mimeType?: unknown; data?: unknown; byteLength?: unknown };
    const isImage = block.type === 'image' || (typeof block.mimeType === 'string' && block.mimeType.startsWith('image/'));
    if (!isImage) continue;
    imageCount += 1;
    imageBytes += traceImageBytes(block);
  }
  return imageCount === 0 ? undefined : { imageCount, imageBytes };
}
