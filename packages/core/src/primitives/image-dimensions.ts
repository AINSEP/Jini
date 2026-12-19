import { hasJpegSignature, hasPngSignature } from './image-signatures.js';

type Dimensions = { width: number; height: number };

const DEFAULT_SCAN_BYTES = 256 * 1024;

function readPngDimensions(header: DataView): Dimensions | undefined {
  // Include the entire first chunk, including room for its CRC.
  if (header.byteLength < 33 || header.getUint32(8) !== 13 || header.getUint32(12) !== 0x49484452) return undefined;
  const width = header.getUint32(16);
  const height = header.getUint32(20);
  return width > 0 && height > 0 && width <= 0x7fffffff && height <= 0x7fffffff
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

function readJpegDimensions(header: DataView): Dimensions | undefined {
  let offset = 2;
  while (offset < header.byteLength) {
    if (header.getUint8(offset++) !== 0xff) return undefined;
    while (offset < header.byteLength && header.getUint8(offset) === 0xff) offset++;
    if (offset === header.byteLength) return undefined;
    const marker = header.getUint8(offset++);
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (marker < 0xc0 || marker === 0xd8 || marker === 0xd9 || marker === 0xda) return undefined;
    if (offset + 2 > header.byteLength) return undefined;
    const length = header.getUint16(offset);
    if (length < 2 || offset + length > header.byteLength) return undefined;
    if (marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return readJpegFrame(header, offset, length);
    }
    offset += length;
  }
  return undefined;
}

/** Read leading PNG or JPEG dimensions within the scan budget without decoding pixels. */
export function readImageHeader(
  { body }: { body: Uint8Array },
  { maxScanBytes = DEFAULT_SCAN_BYTES }: { maxScanBytes?: number } = {},
): { mimeType: 'image/png' | 'image/jpeg'; width: number; height: number } | undefined {
  const prefix = body.subarray(0, Math.max(0, maxScanBytes));
  const header = new DataView(prefix.buffer, prefix.byteOffset, prefix.byteLength);
  if (hasPngSignature({ body: prefix })) {
    const dimensions = readPngDimensions(header);
    return dimensions && { mimeType: 'image/png', ...dimensions };
  }
  if (hasJpegSignature({ body: prefix })) {
    const dimensions = readJpegDimensions(header);
    return dimensions && { mimeType: 'image/jpeg', ...dimensions };
  }
  return undefined;
}
