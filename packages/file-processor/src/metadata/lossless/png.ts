import { crc32 } from 'node:zlib';
import { malformed } from './errors.js';
import { assertExifBlocks, drop, nextExifBlock, trimmed, type ExifBlocks, type Scrub } from './exif.js';

const renderingChunks = [
  'IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'bKGD', 'sBIT', 'pHYs', 'sCAL',
  'cHRM', 'gAMA', 'iCCP', 'sRGB', 'cICP', 'mDCV', 'cLLI', 'acTL', 'fcTL', 'fdAT',
] as const;

const MAX_CHUNKS = 524_288;

function pngChunk(bytes: Buffer, start: number) {
  if (start + 12 > bytes.length) return malformed();
  const size = bytes.readUInt32BE(start);
  const end = start + size + 12;
  if (size > 0x7fffffff || end > bytes.length) return malformed();
  const type = bytes.toString('latin1', start + 4, start + 8);
  const checksum = bytes.readUInt32BE(end - 4);
  if (!/^[A-Za-z]{4}$/.test(type) || checksum !== crc32(bytes.subarray(start + 4, end - 4))) return malformed();
  return { type, size, end };
}

function buildChunk(type: string, data: Buffer): Buffer {
  const chunk = Buffer.alloc(data.length + 12);
  chunk.writeUInt32BE(data.length);
  chunk.write(type, 4);
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  return chunk;
}

function pngExif(data: Buffer, blocks: ExifBlocks, scrub: Scrub): Buffer | undefined {
  const orientation = nextExifBlock(data, blocks, scrub);
  return orientation ? buildChunk('eXIf', orientation) : undefined;
}

/** The profile name is free text, so a neutral one replaces it. The compressed profile is copied. */
function neutralProfile(data: Buffer): Buffer {
  // A name of 1 to 79 bytes, a NUL, compression method 0, then the profile.
  const nameEnd = data.indexOf(0);
  if (nameEnd < 1 || nameEnd > 79 || data[nameEnd + 1] !== 0 || data.length <= nameEnd + 2) return malformed();
  return buildChunk('iCCP', Buffer.concat([Buffer.from('icc\0'), data.subarray(nameEnd + 1)]));
}

interface PngSeen { exif: ExifBlocks; profile: boolean }

function once(type: 'profile', seen: PngSeen): void {
  if (seen[type]) malformed();
  seen[type] = true;
}

function keepPngChunk(type: string): boolean {
  if (renderingChunks.some(chunk => chunk === type)) return true;
  // An unknown critical chunk can change decoding. Do not produce a different image by omitting it.
  if (/^[A-Z]/.test(type)) return malformed();
  return false;
}

function assertScale(data: Buffer): void {
  if (data.length > 256 || (data[0] !== 1 && data[0] !== 2)) malformed();
  const dimensions = data.toString('latin1', 1).split('\0');
  if (dimensions.length !== 2) malformed();
  const decimal = /^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
  if (!dimensions.every(value => decimal.test(value) && Number(value) > 0 && Number.isFinite(Number(value)))) malformed();
}

function namedProfile(chunk: Buffer, scrub: Scrub): Buffer {
  const neutral = neutralProfile(chunk.subarray(8, -4));
  if (!neutral.equals(chunk)) drop(scrub, 'PNG colour profile name');
  return neutral;
}

function pngOutputChunk(type: string, chunk: Buffer, seen: PngSeen, scrub: Scrub): Buffer | undefined {
  if (type === 'eXIf') return pngExif(chunk.subarray(8, -4), seen.exif, scrub);
  if (type === 'iCCP') {
    once('profile', seen);
    return namedProfile(chunk, scrub);
  }
  if (type === 'sCAL') assertScale(chunk.subarray(8, -4));
  return keepPngChunk(type) ? chunk : drop(scrub, `PNG ${type} chunk`);
}

const fixedSizes: Readonly<Record<string, number>> = {
  IHDR: 13, cHRM: 32, gAMA: 4, sRGB: 1, pHYs: 9, cICP: 4, mDCV: 24, cLLI: 8,
  acTL: 8, fcTL: 26,
};

function assertPngChunk(type: string, size: number, start: number, color: number | undefined): void {
  if ((start === 8) !== (type === 'IHDR')) malformed();
  const fixed = fixedSizes[type];
  if (fixed !== undefined && fixed !== size) malformed();
  if (type === 'bKGD' && size !== ({ 0: 2, 2: 6, 3: 1, 4: 2, 6: 6 }[color!] ?? 0)) malformed();
  if (type === 'sBIT' && size !== ({ 0: 1, 2: 3, 3: 3, 4: 2, 6: 4 }[color!] ?? 0)) malformed();
}

function assertPngEnd({ size, hasPixels }: { size: number; hasPixels: boolean }): void {
  if (size !== 0 || !hasPixels) malformed();
}

export function stripPng(bytes: Buffer, scrub: Scrub): Buffer {
  const chunks = [bytes.subarray(0, 8)];
  const seen: PngSeen = { exif: { count: 0, settled: false }, profile: false };
  let hasPixels = false;
  let count = 0;
  for (let start = 8; start < bytes.length;) {
    count += 1;
    // Encoders split picture data into chunks of a few KiB, so a large file has many.
    if (count > MAX_CHUNKS) return malformed();
    const { type, size, end } = pngChunk(bytes, start);
    assertPngChunk(type, size, start, bytes[25]);
    if (type === 'IEND') {
      assertPngEnd({ size, hasPixels });
      assertExifBlocks(seen.exif);
      trimmed(scrub, bytes.length - end);
      return Buffer.concat([...chunks, bytes.subarray(start, end)]);
    }
    if (type === 'IDAT') hasPixels = true;
    const chunk = pngOutputChunk(type, bytes.subarray(start, end), seen, scrub);
    if (chunk) chunks.push(chunk);
    start = end;
  }
  return malformed();
}
