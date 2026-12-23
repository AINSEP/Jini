import { crc32 } from 'node:zlib';
import { malformed, orientationOnly } from './exif.js';

const renderingChunks = [
  'IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'bKGD', 'sBIT', 'pHYs', 'sCAL',
  'cHRM', 'gAMA', 'iCCP', 'sRGB', 'cICP', 'mDCV', 'cLLI', 'acTL', 'fcTL', 'fdAT',
] as const;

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

function pngOrientation(data: Buffer): Buffer | undefined {
  const orientation = orientationOnly(data);
  return orientation ? buildChunk('eXIf', orientation) : undefined;
}

/** The profile name is free text, so a neutral one replaces it. The compressed profile is copied. */
function neutralProfile(data: Buffer): Buffer {
  // A name of 1 to 79 bytes, a NUL, compression method 0, then the profile.
  const nameEnd = data.indexOf(0);
  if (nameEnd < 1 || nameEnd > 79 || data[nameEnd + 1] !== 0 || data.length <= nameEnd + 2) return malformed();
  return buildChunk('iCCP', Buffer.concat([Buffer.from('icc\0'), data.subarray(nameEnd + 1)]));
}

interface PngSeen { exif: boolean; profile: boolean }

function once(type: keyof PngSeen, seen: PngSeen): void {
  if (seen[type]) malformed();
  seen[type] = true;
}

function keepPngChunk(type: string): boolean {
  if (renderingChunks.some(chunk => chunk === type)) return true;
  // An unknown critical chunk can change decoding. Do not produce a different image by omitting it.
  if (/^[A-Z]/.test(type)) return malformed();
  return false;
}

function pngOutputChunk(type: string, chunk: Buffer, seen: PngSeen): Buffer | undefined {
  if (type === 'eXIf') {
    once('exif', seen);
    return pngOrientation(chunk.subarray(8, -4));
  }
  if (type === 'iCCP') {
    once('profile', seen);
    return neutralProfile(chunk.subarray(8, -4));
  }
  return keepPngChunk(type) ? chunk : undefined;
}

function assertPngEnd({ size, end, hasPixels, length }: {
  size: number; end: number; hasPixels: boolean; length: number;
}): void {
  if (size !== 0 || end !== length || !hasPixels) malformed();
}

export function stripPng(bytes: Buffer): Buffer {
  const chunks = [bytes.subarray(0, 8)];
  const seen = { exif: false, profile: false };
  let hasPixels = false;
  for (let start = 8; start < bytes.length;) {
    const { type, size, end } = pngChunk(bytes, start);
    if ((start === 8) !== (type === 'IHDR')) return malformed();
    if (type === 'IEND') {
      assertPngEnd({ size, end, hasPixels, length: bytes.length });
      return Buffer.concat([...chunks, bytes.subarray(start)]);
    }
    if (type === 'IDAT') hasPixels = true;
    const chunk = pngOutputChunk(type, bytes.subarray(start, end), seen);
    if (chunk) chunks.push(chunk);
    start = end;
  }
  return malformed();
}
