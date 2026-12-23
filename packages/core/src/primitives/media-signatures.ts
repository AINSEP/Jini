import { hasAvifSignature, hasGifSignature, hasJpegSignature, hasPngSignature, hasWebpSignature } from './image-signatures.js';

export type BinaryMediaMime =
  | 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp' | 'image/avif'
  | 'image/heic' | 'image/tiff' | 'image/vnd.adobe.photoshop'
  | 'audio/wav' | 'audio/aiff' | 'audio/flac' | 'audio/ogg' | 'audio/mp4'
  | 'audio/aac' | 'audio/mpeg' | 'video/quicktime' | 'video/mp4' | 'video/webm';

const audioBrands: ReadonlySet<string> = new Set(['M4A ', 'M4B ', 'M4P ']);
/** `iso3` to `iso9` are the later base-media editions, which fragmented MP4 files declare. */
const videoBrands: ReadonlySet<string> = new Set([
  'isom', 'iso2', 'iso3', 'iso4', 'iso5', 'iso6', 'iso7', 'iso8', 'iso9', 'mp41', 'mp42', 'avc1', 'M4V ',
]);
/** HEVC still images, single and sequence. The shared `mif1` brand alone does not name the codec. */
const heicBrands: ReadonlySet<string> = new Set(['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx', 'hevm', 'hevs']);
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

  return classifyBrands(readBrands(body, end));
}

/** The major brand first, then the compatible ones. */
function readBrands(body: Uint8Array, end: number): string[] {
  const brands: string[] = [];
  // The four bytes after the major brand are the minor version, not another brand.
  for (let offset = 8; offset < end; offset += offset === 8 ? 8 : 4) {
    brands.push(String.fromCharCode(body[offset]!, body[offset + 1]!, body[offset + 2]!, body[offset + 3]!));
  }
  return brands;
}

function classifyBrands(brands: readonly string[]): 'image/heic' | 'audio/mp4' | 'video/mp4' | undefined {
  if (brands.some(brand => heicBrands.has(brand))) return 'image/heic';
  // Apple video lists the audio brand as compatible, so its own major brand decides first. A generic
  // major brand such as `isom` says nothing about the tracks, so there an audio brand still wins.
  if (brands[0] === 'M4V ') return 'video/mp4';
  if (brands.some(brand => audioBrands.has(brand))) return 'audio/mp4';
  return brands.some(brand => videoBrands.has(brand)) ? 'video/mp4' : undefined;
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
  if (!isEbmlWidthValid(width, end - offset, isId)) return undefined;
  let value = isId ? first : first & (mask - 1);
  for (let i = 1; i < width; i++) value = value * 256 + body[offset + i]!;
  if (!isId && !isBoundedEbmlSize(value, end, width)) return undefined;
  return { value, next: offset + width };
}

function isEbmlWidthValid(width: number, remaining: number, isId: boolean): boolean {
  // EBML IDs are at most four bytes, while sizes can use the full eight.
  return width <= remaining && (!isId || width <= 4);
}

function isBoundedEbmlSize(value: number, end: number, width: number): boolean {
  // An all-ones size denotes unknown length, which cannot bound the header scan.
  return value <= end && value !== 2 ** (7 * width) - 1;
}

function readEbmlSize(body: Uint8Array, offset: number, end: number) {
  const size = readEbmlInteger(body, offset, end, false);
  // The element payload must fit after its size field within the current container.
  if (!size || size.next + size.value > end) return undefined;
  return size;
}

function readEbmlElement(body: Uint8Array, offset: number, end: number) {
  const id = readEbmlInteger(body, offset, end, true);
  if (!id) return undefined;
  const size = readEbmlSize(body, id.next, end);
  if (!size) return undefined;
  return { id: id.value, size: size.value, payloadOffset: size.next };
}

function hasWebmDocType(body: Uint8Array): boolean {
  const header = readEbmlSize(body, 4, body.length);
  if (!header) return false;
  const end = header.next + header.value;
  let offset = header.next;
  let docType: boolean | undefined;
  while (offset < end) {
    const element = readEbmlElement(body, offset, end);
    if (!element) return false;
    const { id, size, payloadOffset } = element;
    offset = payloadOffset + size;
    // Other header elements can surround the single DocType element.
    if (id !== 0x4282) continue;
    if (docType !== undefined) return false;
    docType = size === 4 && matches(body, payloadOffset, 'webm');
  }
  return docType === true;
}

function frameOffset(body: Uint8Array): number | undefined {
  if (!matches(body, 0, 'ID3')) return 0;
  if (body.length < 10 || body[3]! < 2 || body[3]! > 4 || body[4] === 0xff) return undefined;
  const size = readId3TagSize(body);
  if (size === undefined) return undefined;
  const footerOffset = 10 + size;
  if (hasId3FooterFlag(body)) {
    return hasId3Footer(body, footerOffset) ? footerOffset + 10 : undefined;
  }
  return footerOffset <= body.length ? footerOffset : undefined;
}

function hasId3FooterFlag(body: Uint8Array): boolean {
  // Only ID3v2.4 supports a footer after the tag payload.
  return body[3] === 4 && (body[5]! & 0x10) !== 0;
}

function readId3TagSize(body: Uint8Array): number | undefined {
  let size = 0;
  for (let i = 6; i < 10; i++) {
    const byte = body[i]!;
    if (byte & 0x80) return undefined;
    size = size * 128 + byte;
  }
  return size;
}

function hasId3Footer(body: Uint8Array, offset: number): boolean {
  if (offset + 10 > body.length || !matches(body, offset, '3DI')) return false;
  // The footer mirrors the header's version, flags and size after its reversed tag.
  for (let i = 3; i < 10; i++) {
    if (body[i] !== body[offset + i]) return false;
  }
  return true;
}

function hasMpegFrameHeader(second: number, third: number): boolean {
  // MPEG audio reserves one version and layer code zero.
  if ((second & 0xe0) !== 0xe0 || (second & 0x18) === 0x08 || (second & 6) === 0) return false;
  const bitrate = third >> 4;
  return bitrate > 0 && bitrate < 15 && (third & 12) !== 12;
}

function sniffAudioFrame(body: Uint8Array): 'audio/aac' | 'audio/mpeg' | undefined {
  const offset = frameOffset(body);
  if (offset === undefined || offset + 4 > body.length || body[offset] !== 0xff) return undefined;
  const second = body[offset + 1]!;
  const third = body[offset + 2]!;
  if ((second & 0xf6) === 0xf0 && ((third >> 2) & 15) < 13) return 'audio/aac';
  return hasMpegFrameHeader(second, third) ? 'audio/mpeg' : undefined;
}

/** Photoshop documents: version 1 is PSD, version 2 is the large-document PSB. */
function hasPhotoshopSignature(body: Uint8Array): boolean {
  return matches(body, 0, '8BPS\0\x01') || matches(body, 0, '8BPS\0\x02');
}

/** Little- or big-endian TIFF. Camera raw formats built on TIFF open with the same bytes. */
function hasTiffSignature(body: Uint8Array): boolean {
  return matches(body, 0, 'II*\0') || matches(body, 0, 'MM\0*');
}

function sniffImageSignature(input: { body: Uint8Array }): BinaryMediaMime | undefined {
  if (hasPngSignature(input)) return 'image/png';
  if (hasJpegSignature(input)) return 'image/jpeg';
  if (hasGifSignature(input)) return 'image/gif';
  if (hasWebpSignature(input)) return 'image/webp';
  if (hasPhotoshopSignature(input.body)) return 'image/vnd.adobe.photoshop';
  if (hasTiffSignature(input.body)) return 'image/tiff';
  return undefined;
}

function hasWaveSignature(body: Uint8Array): boolean {
  return matches(body, 8, 'WAVE')
    && (matches(body, 0, 'RIFF') || matches(body, 0, 'RF64') || matches(body, 0, 'RIFX'));
}

function hasAiffSignature(body: Uint8Array): boolean {
  return matches(body, 0, 'FORM') && (matches(body, 8, 'AIFF') || matches(body, 8, 'AIFC'));
}

/** Recognize media from a bounded byte prefix without decoding it. */
export function sniffBinaryMedia({ body }: { body: Uint8Array }): BinaryMediaMime | undefined {
  const prefix = body.subarray(0, 64 * 1024);
  const image = sniffImageSignature({ body: prefix });
  if (image) return image;
  if (matches(prefix, 4, 'ftyp')) return sniffFtyp(prefix);

  return sniffAudioOrWebm(prefix);
}

function sniffAudioOrWebm(prefix: Uint8Array): BinaryMediaMime | undefined {
  if (hasWaveSignature(prefix)) return 'audio/wav';
  if (hasAiffSignature(prefix)) return 'audio/aiff';
  if (matches(prefix, 0, 'fLaC')) return 'audio/flac';
  // Recognized container tags own detection even if their codec or header is invalid.
  if (matches(prefix, 0, 'OggS')) return hasOggAudioMarker(prefix) ? 'audio/ogg' : undefined;
  if (matches(prefix, 0, '\x1a\x45\xdf\xa3')) return hasWebmDocType(prefix) ? 'video/webm' : undefined;
  return sniffAudioFrame(prefix);
}
