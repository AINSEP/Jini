import { assertImageDecodes } from '../adapters/image.sharp.js';
import { assertPngImageData } from './apng.js';
import { ImageMetadataScrubError, malformed } from './errors.js';
import { type ExifAllowList, type ExifDirectory, type ImageMetadataLeftover, type Scrub } from './exif.js';
import { stripGif } from './gif.js';
import { stripJpeg } from './jpeg.js';
import { stripPng } from './png.js';
import { stripTiff } from './tiff.js';
import { stripWebp } from './webp.js';

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const MAX_BYTES = 256 * 1024 * 1024;

export interface LosslessImageMetadataOptions {
  /** Maximum input size in bytes before copying or decoding. Defaults to 256 MiB. */
  readonly maxBytes?: number;
  /** Numeric EXIF tag IDs to retain. Orientation and ICC profiles are retained by default.
   * A plain list is matched in every EXIF directory, and location fields are numbered 0 to 31,
   * so listing any of those there can keep location. A list per directory keeps a number only
   * where it is listed, so `{ interop: [1, 2] }` keeps no location.
   */
  readonly allowedExifTags?: readonly number[] | Readonly<Partial<Record<ExifDirectory, readonly number[]>>>;
}

/** Opt-in `allowedExifTags` for when, with what camera and lens, and at what exposure a picture was taken.
 * Holds no location, serial number, owner or author field.
 */
export const CAPTURE_EXIF_TAGS: readonly number[] = Object.freeze([
  0x010f, 0x0110, 0x0132, // camera make and model, file date
  0x9003, 0x9004, 0x9010, 0x9011, 0x9012, 0x9290, 0x9291, 0x9292, // capture time, zone and fractions
  0x829a, 0x829d, 0x8822, 0x8827, 0x8830, 0x8832, // exposure time, aperture, program, sensitivity
  0x9201, 0x9202, 0x9204, 0x9205, 0x9207, 0x9209, 0x920a, // shutter, bias, metering, flash, focal length
  0xa402, 0xa403, 0xa405, 0xa433, 0xa434, // exposure mode, white balance, 35mm length, lens make and model
]);

function isPng(bytes: Buffer): boolean {
  return bytes.subarray(0, 8).equals(PNG_SIGNATURE);
}

function stripContainer(bytes: Buffer, scrub: Scrub): Buffer {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return stripJpeg(bytes, scrub);
  if (isPng(bytes)) return stripPng(bytes, scrub);
  if (/^GIF8[79]a$/.test(bytes.toString('latin1', 0, 6))) return stripGif(bytes, scrub);
  if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') return stripWebp(bytes, scrub);
  const order = bytes.toString('latin1', 0, 2);
  if (order === 'II' || order === 'MM') return stripTiff(bytes, scrub) ?? malformed();
  return malformed();
}

function tagSet(tags: readonly number[]): ReadonlySet<number> {
  if (tags.length > 65_536) return malformed();
  const allowed = new Set<number>();
  for (const tag of tags) {
    if (!Number.isInteger(tag) || tag < 0 || tag > 0xffff) return malformed();
    allowed.add(tag);
  }
  return allowed;
}

function allowedTags(tags: NonNullable<LosslessImageMetadataOptions['allowedExifTags']>): ExifAllowList {
  if (Array.isArray(tags)) return tagSet(tags);
  const lists = tags as Exclude<typeof tags, readonly number[]>;
  const sets = {
    image: tagSet(lists.image ?? []), exif: tagSet(lists.exif ?? []),
    gps: tagSet(lists.gps ?? []), interop: tagSet(lists.interop ?? []),
  };
  return { has: (tag, directory) => sets[directory].has(tag) };
}

function checkSize(bytes: Uint8Array, maxBytes: number) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0 || bytes.byteLength > maxBytes) {
    throw new ImageMetadataScrubError('size-limit');
  }
}

const unreported = (): void => {};

/** Verify the entire container, including rewritten EXIF and zeroed TIFF gaps. */
export function assertScrubbedContainer(bytes: Buffer, allow: ExifAllowList): void {
  if (!stripContainer(bytes, { allow, found: unreported }).equals(bytes)) {
    throw new ImageMetadataScrubError('leftover-metadata');
  }
}

/** List what `stripImageMetadataLosslessly` would still remove; an empty list means nothing is left.
 * Reads the container only and does not decode the picture. Removed bytes with no name of their own,
 * such as data hidden in TIFF gaps, are reported as `other`.
 */
export function findImageMetadataLeftovers(
  { bytes }: { bytes: Uint8Array },
  { allowedExifTags = [], maxBytes = MAX_BYTES }: LosslessImageMetadataOptions = {},
): ImageMetadataLeftover[] {
  checkSize(bytes, maxBytes);
  const input = Buffer.from(bytes);
  const leftovers: ImageMetadataLeftover[] = [];
  const output = stripContainer(input, { allow: allowedTags(allowedExifTags), found: item => leftovers.push(item) });
  if (!leftovers.length && !output.equals(input)) leftovers.push({ kind: 'other' });
  return leftovers;
}

/** Remove image metadata without re-encoding JPEG, PNG, WebP or GIF. Classic TIFF is also supported.
 * Verifies the scrubbed container and checks that the image decodes before returning it.
 * Bytes after the end of the picture and any later EXIF block are removed before verification.
 * @throws If the format is unsupported, its container is malformed, or the codec cannot decode it.
 */
export async function stripImageMetadataLosslessly(
  { bytes }: { bytes: Uint8Array },
  { allowedExifTags = [], maxBytes = MAX_BYTES }: LosslessImageMetadataOptions = {},
): Promise<Uint8Array> {
  checkSize(bytes, maxBytes);
  const allow = allowedTags(allowedExifTags);
  // Snapshot before awaiting the decoder so the validated input and returned segments agree.
  const output = stripContainer(Buffer.from(bytes), { allow, found: unreported });
  assertScrubbedContainer(output, allow);
  if (isPng(output)) await assertPngImageData(output);
  await assertImageDecodes({ bytes: output }).catch((cause: unknown) => {
    throw new ImageMetadataScrubError('invalid-image', { cause });
  });
  return output;
}
