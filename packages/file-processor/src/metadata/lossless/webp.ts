import { malformed, scrubExif } from './exif.js';

const EXIF_FLAG = 0x08;
const XMP_FLAG = 0x04;
const renderingChunks = ['VP8 ', 'VP8L', 'VP8X', 'ICCP', 'ALPH', 'ANIM'] as const;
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

/** An animation frame holds a chunk list of its own, so metadata can hide inside it. */
function animationFrame(data: Buffer): Buffer {
  if (data.length < FRAME_HEADER || (data[15]! & 0xfc)) return malformed();
  const kept = [data.subarray(0, FRAME_HEADER)];
  for (let start = FRAME_HEADER; start < data.length;) {
    const { type, end } = webpChunk(data, start);
    if (frameChunks.some(chunk => chunk === type)) {
      if (kept.length === 3) return malformed();
      kept.push(data.subarray(start, end));
    }
    start = end;
  }
  assertFrameChunks(kept.slice(1));
  return buildChunk('ANMF', Buffer.concat(kept));
}

function assertFrameChunks(chunks: Buffer[]): void {
  const sequence = chunks.map(chunk => chunk.toString('latin1', 0, 4)).join('');
  if (sequence !== 'VP8 ' && sequence !== 'VP8L' && sequence !== 'ALPHVP8 ') malformed();
}

function sanitizedFlags(chunk: Buffer, hasOrientation: boolean): Buffer {
  const output = Buffer.from(chunk);
  output[8] = (output[8]! & ~(EXIF_FLAG | XMP_FLAG)) | (hasOrientation ? EXIF_FLAG : 0);
  return output;
}

interface WebpMetadata {
  extended: boolean;
  exifSeen: boolean;
  orientation: boolean;
  profile: boolean;
  animated: boolean;
}

function webpExif(data: Buffer, metadata: WebpMetadata, allow: ReadonlySet<number>): Buffer | undefined {
  if (!metadata.extended || metadata.exifSeen) return malformed();
  metadata.exifSeen = true;
  const orientation = scrubExif(data, allow);
  metadata.orientation = orientation !== undefined;
  return orientation ? buildChunk('EXIF', orientation) : undefined;
}

function markExtended(bytes: Buffer, start: number, size: number, metadata: WebpMetadata): void {
  if (start !== 12 || size !== 10) malformed();
  if ((bytes[start + 8]! & 0xc1) || bytes.readUIntBE(start + 9, 3) !== 0) malformed();
  metadata.extended = true;
}

function webpOutputChunk(bytes: Buffer, start: number, chunk: ReturnType<typeof webpChunk>, metadata: WebpMetadata, allow: ReadonlySet<number>): Buffer | undefined {
  const { type, size, end } = chunk;
  if (type === 'VP8X') markExtended(bytes, start, size, metadata);
  const data = bytes.subarray(start + 8, start + 8 + size);
  if (type === 'EXIF') return webpExif(data, metadata, allow);
  if (type === 'ANMF') return animationFrame(data);
  // This chunk has one fixed layout; anything longer would carry extra bytes through.
  if (type === 'ANIM') {
    if (metadata.animated || size !== ANIMATION_HEADER) return malformed();
    metadata.animated = true;
  }
  if (type === 'ICCP') {
    if (metadata.profile) return malformed();
    metadata.profile = true;
  }
  return renderingChunks.some(chunk => chunk === type) ? bytes.subarray(start, end) : undefined;
}

function assertWebpFlags(extended: Buffer | undefined, metadata: WebpMetadata): void {
  const flags = metadata.extended ? extended![8]! : 0;
  if (Boolean(flags & 0x20) !== metadata.profile || Boolean(flags & 0x02) !== metadata.animated) malformed();
}

export function stripWebp(bytes: Buffer, allow: ReadonlySet<number>): Buffer {
  if (bytes.length < 12 || bytes.readUInt32LE(4) !== bytes.length - 8) return malformed();
  const chunks: Buffer[] = [bytes.subarray(0, 12)];
  const metadata: WebpMetadata = { extended: false, exifSeen: false, orientation: false, profile: false, animated: false };
  let count = 0;
  for (let start = 12; start < bytes.length;) {
    count += 1;
    if (count > 65_536) return malformed();
    const chunk = webpChunk(bytes, start);
    const output = webpOutputChunk(bytes, start, chunk, metadata, allow);
    if (output) chunks.push(output);
    start = chunk.end;
  }
  assertWebpFlags(chunks[1], metadata);
  if (metadata.extended) chunks[1] = sanitizedFlags(chunks[1]!, metadata.orientation);
  const output = Buffer.concat(chunks);
  output.writeUInt32LE(output.length - 8, 4);
  return output;
}
