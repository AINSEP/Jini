import { malformed, orientationOnly } from './exif.js';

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
  if (data.length < FRAME_HEADER) return malformed();
  const kept = [data.subarray(0, FRAME_HEADER)];
  for (let start = FRAME_HEADER; start < data.length;) {
    const { type, end } = webpChunk(data, start);
    if (frameChunks.some(chunk => chunk === type)) kept.push(data.subarray(start, end));
    start = end;
  }
  return buildChunk('ANMF', Buffer.concat(kept));
}

function sanitizedFlags(chunk: Buffer, hasOrientation: boolean): Buffer {
  const output = Buffer.from(chunk);
  output[8] = (output[8]! & ~(EXIF_FLAG | XMP_FLAG)) | (hasOrientation ? EXIF_FLAG : 0);
  return output;
}

interface WebpMetadata { extended: boolean; exifSeen: boolean; orientation: boolean }

function webpExif(data: Buffer, metadata: WebpMetadata): Buffer | undefined {
  if (!metadata.extended || metadata.exifSeen) return malformed();
  metadata.exifSeen = true;
  const orientation = orientationOnly(data);
  metadata.orientation = orientation !== undefined;
  return orientation ? buildChunk('EXIF', orientation) : undefined;
}

function webpOutputChunk(bytes: Buffer, start: number, chunk: ReturnType<typeof webpChunk>, metadata: WebpMetadata): Buffer | undefined {
  const { type, size, end } = chunk;
  if (type === 'VP8X') {
    if (start !== 12 || size !== 10) return malformed();
    metadata.extended = true;
  }
  const data = bytes.subarray(start + 8, start + 8 + size);
  if (type === 'EXIF') return webpExif(data, metadata);
  if (type === 'ANMF') return animationFrame(data);
  // This chunk has one fixed layout; anything longer would carry extra bytes through.
  if (type === 'ANIM' && size !== ANIMATION_HEADER) return malformed();
  return renderingChunks.some(chunk => chunk === type) ? bytes.subarray(start, end) : undefined;
}

export function stripWebp(bytes: Buffer): Buffer {
  if (bytes.length < 12 || bytes.readUInt32LE(4) !== bytes.length - 8) return malformed();
  const chunks: Buffer[] = [bytes.subarray(0, 12)];
  const metadata: WebpMetadata = { extended: false, exifSeen: false, orientation: false };
  for (let start = 12; start < bytes.length;) {
    const chunk = webpChunk(bytes, start);
    const output = webpOutputChunk(bytes, start, chunk, metadata);
    if (output) chunks.push(output);
    start = chunk.end;
  }
  if (metadata.extended) chunks[1] = sanitizedFlags(chunks[1]!, metadata.orientation);
  const output = Buffer.concat(chunks);
  output.writeUInt32LE(output.length - 8, 4);
  return output;
}
