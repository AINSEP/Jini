import { createHash } from 'node:crypto';

/** Lowercase SHA-256 of raw bytes or UTF-8 text, without a browser-side dependency. */
export function sha256Hex({ bytes }: { bytes: Uint8Array | string }, _options = {}): string {
  return createHash('sha256').update(bytes).digest('hex');
}
