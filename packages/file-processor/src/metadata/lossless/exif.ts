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

export function malformed(): never {
  throw new ImageMetadataScrubError('invalid-image');
}

export function isExif(bytes: Buffer): boolean {
  return bytes.subarray(0, EXIF_PREFIX.length).equals(EXIF_PREFIX);
}

/** With default settings, replace the metadata block with an IFD containing only the rendering orientation.
 * Orientation shares the original block with camera and location tags, so removing the
 * whole block without this replacement can rotate or mirror the resulting image.
 */
export function scrubExif(bytes: Buffer, allow: ReadonlySet<number>): Buffer | undefined {
  const prefix = isExif(bytes) ? EXIF_PREFIX : bytes.subarray(0, 0);
  const output = stripTiff(bytes.subarray(prefix.length), allow, true);
  return output && Buffer.concat([prefix, output]);
}
