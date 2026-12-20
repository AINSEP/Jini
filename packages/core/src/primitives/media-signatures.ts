import { hasAvifSignature, hasGifSignature, hasJpegSignature, hasPngSignature, hasWebpSignature } from './image-signatures.js';

export type BinaryMediaMime =
  | 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp' | 'image/avif'
  | 'audio/wav' | 'audio/aiff' | 'audio/flac' | 'audio/ogg' | 'audio/mp4'
  | 'audio/aac' | 'audio/mpeg' | 'video/quicktime' | 'video/mp4' | 'video/webm';

const audioBrands: ReadonlySet<string> = new Set(['M4A ', 'M4B ', 'M4P ']);
const videoBrands: ReadonlySet<string> = new Set(['isom', 'iso2', 'mp41', 'mp42', 'avc1']);
const oggMarkers = ['OpusHead', '\x01vorbis', '\x7fFLAC'];

function matches(body: Uint8Array, offset: number, tag: string): boolean {
  if (offset + tag.length > body.length) return false;
  for (let i = 0; i < tag.length; i++) {
    if (body[offset + i] !== tag.charCodeAt(i)) return false;
  }
  return true;
}

function sniffFtyp(body: Uint8Array): BinaryMediaMime | undefined {
  if (body.length < 16) return undefined;
  const end = new DataView(body.buffer, body.byteOffset, body.byteLength).getUint32(0);
  if (end < 16 || end > body.length || end % 4 !== 0) return undefined;
  if (hasAvifSignature({ body })) return 'image/avif';
  if (matches(body, 8, 'qt  ')) return 'video/quicktime';

  let hasVideoBrand = false;
  for (let offset = 8; offset < end; offset += offset === 8 ? 8 : 4) {
    const brand = String.fromCharCode(body[offset]!, body[offset + 1]!, body[offset + 2]!, body[offset + 3]!);
    if (audioBrands.has(brand)) return 'audio/mp4';
    if (videoBrands.has(brand)) hasVideoBrand = true;
  }
  return hasVideoBrand ? 'video/mp4' : undefined;
}

function hasOggAudioMarker(body: Uint8Array): boolean {
  if (body.length < 27 || body[4] !== 0 || (body[5]! & 1) !== 0) return false;
  const packetOffset = 27 + body[26]!;
  if (packetOffset === 27 || packetOffset > body.length) return false;
  return oggMarkers.some(marker => body[27]! >= marker.length && matches(body, packetOffset, marker));
}

/** Read an EBML variable-width integer, keeping the marker bit only for element IDs. */
function readEbmlInteger(body: Uint8Array, offset: number, end: number, isId: boolean) {
  const first = body[offset];
  if (!first || offset >= end) return undefined;
  let mask = 0x80;
  let width = 1;
  while (!(first & mask)) {
    width++;
    mask >>= 1;
  }
  if (offset + width > end || (isId && width > 4)) return undefined;
  let value = isId ? first : first & (mask - 1);
  for (let i = 1; i < width; i++) value = value * 256 + body[offset + i]!;
  if (!isId && (value > end || value === 2 ** (7 * width) - 1)) return undefined;
  return { value, next: offset + width };
}

function hasWebmDocType(body: Uint8Array): boolean {
  const header = readEbmlInteger(body, 4, body.length, false);
  if (!header || header.next + header.value > body.length) return false;
  const end = header.next + header.value;
  let offset = header.next;
  let docType: boolean | undefined;
  while (offset < end) {
    const id = readEbmlInteger(body, offset, end, true);
    if (!id) return false;
    const size = readEbmlInteger(body, id.next, end, false);
    if (!size || size.next + size.value > end) return false;
    if (id.value === 0x4282) {
      if (docType !== undefined) return false;
      docType = size.value === 4 && matches(body, size.next, 'webm');
    }
    offset = size.next + size.value;
  }
  return docType === true;
}

function frameOffset(body: Uint8Array): number | undefined {
  if (!matches(body, 0, 'ID3')) return 0;
  if (body.length < 10 || body[3]! < 2 || body[3]! > 4 || body[4] === 0xff) return undefined;
  let size = 0;
  for (let i = 6; i < 10; i++) {
    const byte = body[i]!;
    if (byte & 0x80) return undefined;
    size = size * 128 + byte;
  }
  const footerOffset = 10 + size;
  if (body[3] === 4 && (body[5]! & 0x10) !== 0) {
    if (footerOffset + 10 > body.length || !matches(body, footerOffset, '3DI')) return undefined;
    for (let i = 3; i < 10; i++) {
      if (body[i] !== body[footerOffset + i]) return undefined;
    }
    return footerOffset + 10;
  }
  return footerOffset <= body.length ? footerOffset : undefined;
}

function sniffAudioFrame(body: Uint8Array): 'audio/aac' | 'audio/mpeg' | undefined {
  const offset = frameOffset(body);
  if (offset === undefined || offset + 4 > body.length || body[offset] !== 0xff) return undefined;
  const second = body[offset + 1]!;
  const third = body[offset + 2]!;
  if ((second & 0xf6) === 0xf0 && ((third >> 2) & 15) < 13) return 'audio/aac';
  const bitrate = third >> 4;
  if ((second & 0xe0) === 0xe0 && (second & 0x18) !== 0x08 && (second & 6) !== 0
    && bitrate > 0 && bitrate < 15 && (third & 12) !== 12) return 'audio/mpeg';
  return undefined;
}

/** Recognize media from a bounded byte prefix without decoding it. */
export function sniffBinaryMedia({ body }: { body: Uint8Array }): BinaryMediaMime | undefined {
  const prefix = body.subarray(0, 64 * 1024);
  const input = { body: prefix };
  if (hasPngSignature(input)) return 'image/png';
  if (hasJpegSignature(input)) return 'image/jpeg';
  if (hasGifSignature(input)) return 'image/gif';
  if (hasWebpSignature(input)) return 'image/webp';
  if (matches(prefix, 4, 'ftyp')) return sniffFtyp(prefix);

  if (matches(prefix, 8, 'WAVE')
    && (matches(prefix, 0, 'RIFF') || matches(prefix, 0, 'RF64') || matches(prefix, 0, 'RIFX'))) return 'audio/wav';
  if (matches(prefix, 0, 'FORM')
    && (matches(prefix, 8, 'AIFF') || matches(prefix, 8, 'AIFC'))) return 'audio/aiff';
  if (matches(prefix, 0, 'fLaC')) return 'audio/flac';
  if (matches(prefix, 0, 'OggS')) return hasOggAudioMarker(prefix) ? 'audio/ogg' : undefined;
  if (matches(prefix, 0, '\x1a\x45\xdf\xa3')) return hasWebmDocType(prefix) ? 'video/webm' : undefined;
  return sniffAudioFrame(prefix);
}
