import { MalformedExifError } from './errors.js';
import { stripTiff } from './tiff.js';

const EXIF_PREFIX = Buffer.from('Exif\0\0');

/** One thing the scrubber removes, so a caller can tell what a file still carries. */
export type ImageMetadataLeftover =
  | { readonly kind: 'exif-field'; readonly tag: number }
  | { readonly kind: 'block'; readonly name: string }
  | { readonly kind: 'trailing-bytes'; readonly length: number }
  | { readonly kind: 'other' };

/** The EXIF directory a field sits in. `image` covers the first directory, thumbnails and sub-images. */
export type ExifDirectory = 'image' | 'exif' | 'gps' | 'interop';

/** Which fields to retain. A set of tag IDs satisfies it and matches in every directory. */
export interface ExifAllowList {
  has(tag: number, directory: ExifDirectory): boolean;
}

/** What a container scrubber keeps, and where it reports what it removes. */
export interface Scrub {
  readonly allow: ExifAllowList;
  readonly found: (item: ImageMetadataLeftover) => void;
}

export function drop(scrub: Scrub, name: string): undefined {
  scrub.found({ kind: 'block', name });
  return undefined;
}

export function trimmed(scrub: Scrub, length: number): void {
  if (length) scrub.found({ kind: 'trailing-bytes', length });
}

export function isExif(bytes: Buffer): boolean {
  return bytes.subarray(0, EXIF_PREFIX.length).equals(EXIF_PREFIX);
}

/** Replace the metadata block with an IFD containing only the rendering orientation and any allowed tags.
 * Orientation shares the original block with camera and location tags, so removing the
 * whole block without this replacement can rotate or mirror the resulting image.
 */
export function scrubExif(bytes: Buffer, scrub: Scrub): Buffer | undefined {
  const prefix = isExif(bytes) ? EXIF_PREFIX : bytes.subarray(0, 0);
  const output = stripTiff(bytes.subarray(prefix.length), scrub, true);
  return output && Buffer.concat([prefix, output]);
}

const ORIENTATION = 274;

interface TiffHeader {
  readonly little: boolean;
  readonly short: (at: number) => number;
  readonly long: (at: number) => number;
}

/** Byte order and readers for a block with a sound TIFF header, or nothing. */
function tiffHeader(tiff: Buffer): TiffHeader | undefined {
  const order = tiff.toString('latin1', 0, 2);
  if (tiff.length < 8 || (order !== 'II' && order !== 'MM')) return undefined;
  const little = order === 'II';
  const short = (at: number) => little ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at);
  const long = (at: number) => little ? tiff.readUInt32LE(at) : tiff.readUInt32BE(at);
  return short(2) === 42 ? { little, short, long } : undefined;
}

/** Where the first directory holds a usable orientation value. */
function orientationEntry(tiff: Buffer, { short, long }: TiffHeader): number | undefined {
  const directory = long(4);
  if (directory < 8 || directory + 2 > tiff.length) return undefined;
  const end = Math.min(tiff.length, directory + 2 + 12 * short(directory));
  for (let entry = directory + 2; entry + 12 <= end; entry += 12) {
    if (short(entry) === ORIENTATION && short(entry + 2) === 3 && long(entry + 4) === 1) return entry;
  }
  return undefined;
}

/** Orientation from the first directory of a block too damaged to scrub field by field.
 * Builds a new block, so nothing else from the damaged one is carried over.
 */
function salvageOrientation(data: Buffer): Buffer | undefined {
  const prefix = isExif(data) ? EXIF_PREFIX : data.subarray(0, 0);
  const tiff = data.subarray(prefix.length);
  const header = tiffHeader(tiff);
  const entry = header && orientationEntry(tiff, header);
  if (entry === undefined) return undefined;
  const value = header!.short(entry + 8);
  if (value < 1 || value > 8) return undefined;
  // Header, a count of one, the entry and no next directory.
  const clean = Buffer.alloc(26);
  tiff.copy(clean, 0, 0, 4);
  tiff.copy(clean, 10, entry, entry + 8);
  const putShort = (number: number, at: number) => header!.little ? clean.writeUInt16LE(number, at) : clean.writeUInt16BE(number, at);
  const putLong = (number: number, at: number) => header!.little ? clean.writeUInt32LE(number, at) : clean.writeUInt32BE(number, at);
  putLong(8, 4);
  putShort(1, 8);
  putShort(value, 18);
  return Buffer.concat([prefix, clean]);
}

/** The EXIF blocks met so far in one file. */
export interface ExifBlocks {
  count: number;
  /** An output block has been chosen. */
  settled: boolean;
  failure?: { cause: unknown };
}

/** Scrub the next EXIF block of a file. Returns what to write in its place, if anything.
 * An unreadable block is only reported here: `assertExifBlocks` decides once all blocks are counted.
 */
export function nextExifBlock(data: Buffer, blocks: ExifBlocks, scrub: Scrub): Buffer | undefined {
  blocks.count += 1;
  // Readers use the first EXIF block, so a later one is only leftover metadata.
  if (blocks.settled) return drop(scrub, 'second EXIF block');
  try {
    const output = scrubExif(data, scrub);
    blocks.settled = true;
    return output;
  } catch (cause) {
    blocks.failure ??= { cause };
    drop(scrub, 'unreadable EXIF block');
    const orientation = salvageOrientation(data);
    blocks.settled = orientation !== undefined;
    return orientation;
  }
}

/** A file whose only EXIF block is unreadable is refused. With several, the unreadable ones are removed. */
export function assertExifBlocks({ count, failure }: ExifBlocks): void {
  if (count === 1 && failure) throw new MalformedExifError(failure.cause);
}
