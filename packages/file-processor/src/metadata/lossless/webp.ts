import { malformed } from './errors.js';
import { drop, scrubExif, trimmed, type Scrub } from './exif.js';
import { assertIccProfile } from './icc.js';

const EXIF_FLAG = 0x08;
const XMP_FLAG = 0x04;
const frameChunks = ['ALPH', 'VP8 ', 'VP8L'] as const;
const FRAME_HEADER = 16;
const ANIMATION_HEADER = 6;

function webpChunk(bytes: Buffer, start: number) {
  if (start + 8 > bytes.length) return malformed();
  const size = bytes.readUInt32LE(start + 4);
  const end = start + 8 + size + (size % 2);
  if (end > bytes.length || (size % 2 && bytes[end - 1] !== 0)) return malformed();
  return { type: bytes.toString('latin1', start, start + 4), size, end };
}

function buildChunk(type: string, data: Buffer): Buffer {
  const chunk = Buffer.alloc(8 + data.length + (data.length % 2));
  chunk.write(type);
  chunk.writeUInt32LE(data.length, 4);
  data.copy(chunk, 8);
  return chunk;
}

interface Dimensions { width: number; height: number }

function dimensions(bytes: Buffer, at: number): Dimensions {
  return { width: bytes.readUIntLE(at, 3) + 1, height: bytes.readUIntLE(at + 3, 3) + 1 };
}

function frameRegion(data: Buffer, canvas: Dimensions): Dimensions {
  if (data.length < FRAME_HEADER || (data[15]! & 0xfc)) return malformed();
  const region = dimensions(data, 6);
  const right = 2 * data.readUIntLE(0, 3) + region.width;
  const bottom = 2 * data.readUIntLE(3, 3) + region.height;
  if (right > canvas.width || bottom > canvas.height) return malformed();
  return region;
}

/** An animation frame holds a chunk list of its own, so metadata can hide inside it. */
function animationFrame(data: Buffer, metadata: WebpMetadata, scrub: Scrub): Buffer {
  if (!metadata.animated || !metadata.canvas) return malformed();
  const region = frameRegion(data, metadata.canvas);
  const kept = [data.subarray(0, FRAME_HEADER)];
  for (let start = FRAME_HEADER; start < data.length;) {
    const { type, end } = webpChunk(data, start);
    if (frameChunks.some(chunk => chunk === type)) {
      if (kept.length === 3) return malformed();
      kept.push(data.subarray(start, end));
    } else drop(scrub, `WebP ${type.trim()} chunk`);
    start = end;
  }
  metadata.frames += 1;
  const alpha = assertFrameChunks(kept.slice(1), region);
  metadata.alphaChunk ||= alpha;
  return buildChunk('ANMF', Buffer.concat(kept));
}

function assertAlpha(chunk: Buffer, region: Dimensions | undefined): void {
  const size = chunk.readUInt32LE(4);
  const flags = chunk[8]!;
  if (!region || size < 2 || (flags & 0xe2)) malformed();
  if (!(flags & 1) && size !== region.width * region.height + 1) malformed();
}

function assertFrameChunks(chunks: Buffer[], region: Dimensions | undefined): boolean {
  const sequence = chunks.map(chunk => chunk.toString('latin1', 0, 4)).join('');
  if (sequence === 'VP8 ' || sequence === 'VP8L') return false;
  if (sequence !== 'ALPHVP8 ') return malformed();
  assertAlpha(chunks[0]!, region);
  return true;
}

function sanitizedFlags(chunk: Buffer, hasExif: boolean): Buffer {
  const output = Buffer.from(chunk);
  output[8] = (output[8]! & ~(EXIF_FLAG | XMP_FLAG)) | (hasExif ? EXIF_FLAG : 0);
  return output;
}

interface WebpMetadata {
  canvas?: Dimensions;
  exifSeen: boolean;
  hasExif: boolean;
  profile: boolean;
  animated: boolean;
  frames: number;
  alphaChunk: boolean;
  picture: Buffer[];
}

function webpExif(data: Buffer, metadata: WebpMetadata, scrub: Scrub): Buffer | undefined {
  if (!metadata.canvas) return malformed();
  // Readers use the first EXIF block, so a later one is only leftover metadata.
  if (metadata.exifSeen) return drop(scrub, 'second EXIF block');
  metadata.exifSeen = true;
  const exif = scrubExif(data, scrub);
  metadata.hasExif = exif !== undefined;
  return exif ? buildChunk('EXIF', exif) : undefined;
}

function markExtended(bytes: Buffer, start: number, size: number, metadata: WebpMetadata): void {
  if (start !== 12 || size !== 10) malformed();
  if ((bytes[start + 8]! & 0xc1) || bytes.readUIntBE(start + 9, 3) !== 0) malformed();
  metadata.canvas = dimensions(bytes, start + 12);
}

// This chunk has one fixed layout; anything longer would carry extra bytes through.
function markAnimation(size: number, metadata: WebpMetadata): void {
  // This chunk has one fixed layout; anything longer would carry extra bytes through.
  if (metadata.animated || size !== ANIMATION_HEADER) malformed();
  metadata.animated = true;
}

function markProfile(data: Buffer, metadata: WebpMetadata): void {
  if (metadata.profile || metadata.picture.length || metadata.animated) malformed();
  assertIccProfile(data);
  metadata.profile = true;
}

function webpOutputChunk(bytes: Buffer, start: number, chunk: ReturnType<typeof webpChunk>, metadata: WebpMetadata, scrub: Scrub): Buffer | undefined {
  const { type, size, end } = chunk;
  const segment = bytes.subarray(start, end);
  const data = bytes.subarray(start + 8, start + 8 + size);
  switch (type) {
    case 'VP8X':
      markExtended(bytes, start, size, metadata);
      return segment;
    case 'EXIF':
      return webpExif(data, metadata, scrub);
    case 'ANMF':
      return animationFrame(data, metadata, scrub);
    case 'ANIM':
      markAnimation(size, metadata);
      return segment;
    case 'ICCP':
      markProfile(data, metadata);
      return segment;
    case 'ALPH':
    case 'VP8 ':
    case 'VP8L':
      if (metadata.picture.length === 2) return malformed();
      metadata.picture.push(segment);
      return segment;
    default:
      return drop(scrub, `WebP ${type.trim()} chunk`);
  }
}

function assertWebpPicture(metadata: WebpMetadata): void {
  if (metadata.animated) {
    if (!metadata.frames || metadata.picture.length) malformed();
    return;
  }
  metadata.alphaChunk = assertFrameChunks(metadata.picture, metadata.canvas);
}

function assertWebpFlags(extended: Buffer | undefined, metadata: WebpMetadata): void {
  const flags = metadata.canvas ? extended![8]! : 0;
  if (Boolean(flags & 0x20) !== metadata.profile || Boolean(flags & 0x02) !== metadata.animated) malformed();
  if (metadata.alphaChunk && !(flags & 0x10)) malformed();
}

/** The RIFF size says where the picture ends. A size past the end means the file is cut short. */
function riffBytes(bytes: Buffer, scrub: Scrub): Buffer {
  if (bytes.length < 12) return malformed();
  const end = 8 + bytes.readUInt32LE(4);
  if (end < 12 || end > bytes.length) return malformed();
  trimmed(scrub, bytes.length - end);
  return bytes.subarray(0, end);
}

export function stripWebp(input: Buffer, scrub: Scrub): Buffer {
  const bytes = riffBytes(input, scrub);
  const chunks: Buffer[] = [bytes.subarray(0, 12)];
  const metadata: WebpMetadata = {
    exifSeen: false, hasExif: false, profile: false, animated: false, frames: 0, alphaChunk: false, picture: [],
  };
  let count = 0;
  for (let start = 12; start < bytes.length;) {
    count += 1;
    if (count > 65_536) return malformed();
    const chunk = webpChunk(bytes, start);
    const output = webpOutputChunk(bytes, start, chunk, metadata, scrub);
    if (output) chunks.push(output);
    start = chunk.end;
  }
  assertWebpPicture(metadata);
  assertWebpFlags(chunks[1], metadata);
  if (metadata.canvas) chunks[1] = sanitizedFlags(chunks[1]!, metadata.hasExif);
  const output = Buffer.concat(chunks);
  output.writeUInt32LE(output.length - 8, 4);
  return output;
}
