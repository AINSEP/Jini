import { stripTiff } from './tiff.js';

const EXIF_PREFIX = Buffer.from('Exif\0\0');

export class ImageMetadataScrubError extends Error {
  constructor(readonly code: 'invalid-image' | 'leftover-metadata' | 'size-limit', options?: ErrorOptions) {
    super({
      'invalid-image': 'Invalid or unsupported image data',
      'leftover-metadata': 'Image metadata remains after scrubbing',
      'size-limit': 'Image exceeds the metadata scrub size limit',
    }[code], options);
    this.name = 'ImageMetadataScrubError';
  }
}

/** One thing the scrubber removes, so a caller can tell what a file still carries. */
export type ImageMetadataLeftover =
  | { readonly kind: 'exif-field'; readonly tag: number }
  | { readonly kind: 'block'; readonly name: string }
  | { readonly kind: 'trailing-bytes'; readonly length: number }
  | { readonly kind: 'other' };

/** What a container scrubber keeps, and where it reports what it removes. */
export interface Scrub {
  readonly allow: ReadonlySet<number>;
  readonly found: (item: ImageMetadataLeftover) => void;
}

export function drop(scrub: Scrub, name: string): undefined {
  scrub.found({ kind: 'block', name });
  return undefined;
}

export function trimmed(scrub: Scrub, length: number): void {
  if (length) scrub.found({ kind: 'trailing-bytes', length });
}

export function malformed(): never {
  throw new ImageMetadataScrubError('invalid-image');
}

export function isExif(bytes: Buffer): boolean {
  return bytes.subarray(0, EXIF_PREFIX.length).equals(EXIF_PREFIX);
}

export function scrubExif(bytes: Buffer, scrub: Scrub): Buffer | undefined {
  const prefix = isExif(bytes) ? EXIF_PREFIX : bytes.subarray(0, 0);
  const output = stripTiff(bytes.subarray(prefix.length), scrub, true);
  return output && Buffer.concat([prefix, output]);
}
