import { hasGifSignature, hasJpegSignature, hasPngSignature, hasWebpSignature } from './image-signatures.js';

type Dimensions = { width: number; height: number };

const DEFAULT_SCAN_BYTES = 256 * 1024;

function isPngDimension(value: number): boolean {
  // PNG stores dimensions as unsigned integers but limits each axis to 31 bits.
  return value > 0 && value <= 0x7fffffff;
}

function readPngDimensions(header: DataView): Dimensions | undefined {
  // Include the entire first chunk, including room for its CRC.
  if (header.byteLength < 33 || header.getUint32(8) !== 13 || header.getUint32(12) !== 0x49484452) return undefined;
  const width = header.getUint32(16);
  const height = header.getUint32(20);
  return isPngDimension(width) && isPngDimension(height)
    ? { width, height } : undefined;
}

function readJpegFrame(header: DataView, offset: number, length: number): Dimensions | undefined {
  if (length < 8) return undefined;
  const components = header.getUint8(offset + 7);
  if (components === 0 || length !== 8 + 3 * components) return undefined;
  const height = header.getUint16(offset + 3);
  const width = header.getUint16(offset + 5);
  return width > 0 && height > 0 ? { width, height } : undefined;
}

function readJpegMarker(header: DataView, offset: number) {
  if (header.getUint8(offset) !== 0xff) return undefined;
  offset++;
  // A marker may be preceded by any number of extra FF fill bytes.
  while (offset < header.byteLength && header.getUint8(offset) === 0xff) offset++;
  if (offset === header.byteLength) return undefined;
  return { marker: header.getUint8(offset), next: offset + 1 };
}

function isStandaloneJpegMarker(marker: number): boolean {
  // TEM and restart markers have no segment length.
  return marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7);
}

function isJpegHeaderSegment(marker: number): boolean {
  // Stop on invalid markers, a second SOI, EOI, or the start of scan data.
  return marker >= 0xc0 && marker !== 0xd8 && marker !== 0xd9 && marker !== 0xda;
}

function isJpegFrameMarker(marker: number): boolean {
  // Within C0–CF, DHT, JPG and DAC do not start a frame.
  return marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
}

function readJpegSegmentLength(header: DataView, offset: number, marker: number): number | undefined {
  if (!isJpegHeaderSegment(marker) || offset + 2 > header.byteLength) return undefined;
  const length = header.getUint16(offset);
  // The segment length includes the two length bytes and must fit the scan window.
  if (length < 2 || offset + length > header.byteLength) return undefined;
  return length;
}

function readJpegDimensions(header: DataView): Dimensions | undefined {
  let offset = 2;
  while (offset < header.byteLength) {
    const entry = readJpegMarker(header, offset);
    if (!entry) return undefined;
    const { marker, next } = entry;
    offset = next;
    if (isStandaloneJpegMarker(marker)) continue;
    const length = readJpegSegmentLength(header, offset, marker);
    if (length === undefined) return undefined;
    if (isJpegFrameMarker(marker)) return readJpegFrame(header, offset, length);
    offset += length;
  }
  return undefined;
}

function positiveDimensions(width: number, height: number): Dimensions | undefined {
  return width > 0 && height > 0 ? { width, height } : undefined;
}

function readGifDimensions(header: DataView): Dimensions | undefined {
  // The logical screen descriptor ends at byte 13.
  if (header.byteLength < 13) return undefined;
  return positiveDimensions(header.getUint16(6, true), header.getUint16(8, true));
}

const uint24 = (header: DataView, offset: number): number => header.getUint16(offset, true) | (header.getUint8(offset + 2) << 16);

function readLossyWebp(header: DataView): Dimensions | undefined {
  // Only a key frame (low tag bit clear) followed by the start code states a size.
  if (header.byteLength < 30 || (header.getUint8(20) & 1) !== 0 || uint24(header, 23) !== 0x2a019d) return undefined;
  // The top two bits of each axis are a scaling hint, not part of the size.
  return positiveDimensions(header.getUint16(26, true) & 0x3fff, header.getUint16(28, true) & 0x3fff);
}

function readLosslessWebp(header: DataView): Dimensions | undefined {
  if (header.byteLength < 25 || header.getUint8(20) !== 0x2f) return undefined;
  const bits = header.getUint32(21, true);
  // Version 0 is the only one defined.
  return (bits >>> 29) === 0 ? { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 } : undefined;
}

function readExtendedWebp(header: DataView): Dimensions | undefined {
  return header.byteLength < 30 ? undefined : { width: uint24(header, 24) + 1, height: uint24(header, 27) + 1 };
}

const webpChunks: ReadonlyMap<number, { minSize: number; read: (header: DataView) => Dimensions | undefined }> = new Map([
  [0x56503820, { minSize: 10, read: readLossyWebp }], // "VP8 "
  [0x5650384c, { minSize: 5, read: readLosslessWebp }], // "VP8L"
  [0x56503858, { minSize: 10, read: readExtendedWebp }], // "VP8X"
]);

function readWebpDimensions(header: DataView): Dimensions | undefined {
  if (header.byteLength < 20) return undefined;
  const chunk = webpChunks.get(header.getUint32(12));
  return chunk && header.getUint32(16, true) >= chunk.minSize ? chunk.read(header) : undefined;
}

type ImageMimeType = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';

const readers: readonly {
  mimeType: ImageMimeType;
  matches: (required: { body: Uint8Array }) => boolean;
  read: (header: DataView) => Dimensions | undefined;
}[] = [
  { mimeType: 'image/png', matches: hasPngSignature, read: readPngDimensions },
  { mimeType: 'image/jpeg', matches: hasJpegSignature, read: readJpegDimensions },
  { mimeType: 'image/gif', matches: hasGifSignature, read: readGifDimensions },
  { mimeType: 'image/webp', matches: hasWebpSignature, read: readWebpDimensions },
];

/**
 * Read leading PNG or JPEG dimensions within the scan budget without decoding pixels.
 * GIF and WebP dimensions use the same header-only scan budget.
 */
export function readImageHeader(
  { body }: { body: Uint8Array },
  { maxScanBytes = DEFAULT_SCAN_BYTES }: { maxScanBytes?: number } = {},
): { mimeType: ImageMimeType; width: number; height: number } | undefined {
  const prefix = body.subarray(0, Math.max(0, maxScanBytes));
  const header = new DataView(prefix.buffer, prefix.byteOffset, prefix.byteLength);
  const format = readers.find(reader => reader.matches({ body: prefix }));
  const dimensions = format?.read(header);
  return format && dimensions && { mimeType: format.mimeType, ...dimensions };
}
