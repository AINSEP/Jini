import { malformed, orientationOnly } from './exif.js';

const EXIF_FLAG = 0x08;
const XMP_FLAG = 0x04;
const renderingChunks = ['VP8 ', 'VP8L', 'VP8X', 'ICCP', 'ALPH', 'ANIM', 'ANMF'] as const;

function webpChunk(bytes: Buffer, start: number) {
  if (start + 8 > bytes.length) return malformed();
  const size = bytes.readUInt32LE(start + 4);
  const end = start + 8 + size + (size % 2);
  if (end > bytes.length || (size % 2 && bytes[end - 1] !== 0)) return malformed();
  return { type: bytes.toString('latin1', start, start + 4), size, end };
}

function webpOrientation(data: Buffer): Buffer | undefined {
  const orientation = orientationOnly(data);
  if (!orientation) return undefined;
  const chunk = Buffer.alloc(8 + orientation.length + (orientation.length % 2));
  chunk.write('EXIF');
  chunk.writeUInt32LE(orientation.length, 4);
  orientation.copy(chunk, 8);
  return chunk;
}

function sanitizedFlags(chunk: Buffer, hasOrientation: boolean): Buffer {
  const output = Buffer.from(chunk);
  output[8] = (output[8]! & ~(EXIF_FLAG | XMP_FLAG)) | (hasOrientation ? EXIF_FLAG : 0);
  return output;
}

interface WebpMetadata { extended: boolean; exifSeen: boolean; orientation: boolean }

function webpOutputChunk(bytes: Buffer, start: number, chunk: ReturnType<typeof webpChunk>, metadata: WebpMetadata): Buffer | undefined {
  const { type, size, end } = chunk;
  if (type === 'VP8X') {
    if (start !== 12 || size !== 10) return malformed();
    metadata.extended = true;
  }
  if (type === 'EXIF') {
    if (!metadata.extended || metadata.exifSeen) return malformed();
    metadata.exifSeen = true;
    const orientation = webpOrientation(bytes.subarray(start + 8, start + 8 + size));
    metadata.orientation = orientation !== undefined;
    return orientation;
  }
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
