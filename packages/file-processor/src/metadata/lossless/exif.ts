import { stripTiff } from './tiff.js';

const EXIF_PREFIX = Buffer.from('Exif\0\0');

export function isExif(bytes: Buffer): boolean {
  return bytes.subarray(0, EXIF_PREFIX.length).equals(EXIF_PREFIX);
}

/** Replace the metadata block with an IFD containing only the rendering orientation and any allowed tags.
 * Orientation shares the original block with camera and location tags, so removing the
 * whole block without this replacement can rotate or mirror the resulting image.
 */
export function scrubExif(bytes: Buffer, allow: ReadonlySet<number>): Buffer | undefined {
  const prefix = isExif(bytes) ? EXIF_PREFIX : bytes.subarray(0, 0);
  const output = stripTiff(bytes.subarray(prefix.length), allow, true);
  return output && Buffer.concat([prefix, output]);
}
