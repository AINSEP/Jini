import { isExif, malformed, orientationOnly } from './exif.js';

const APP0 = 0xe0;
const APP1 = 0xe1;
const APP2 = 0xe2;
const APP14 = 0xee;
const APP15 = 0xef;
const EOI = 0xd9;
const SOS = 0xda;
const COMMENT = 0xfe;

function markerAt(bytes: Buffer, start: number): { marker: number; after: number } {
  if (bytes[start] !== 0xff) return malformed();
  let offset = start + 1;
  while (bytes[offset] === 0xff) offset++;
  const marker = bytes[offset];
  if (!marker) return malformed();
  return { marker, after: offset + 1 };
}

/** Skip entropy-coded bytes, respecting stuffed 0xff values and restart markers. */
function scanEnd(bytes: Buffer, start: number): number {
  let offset = start;
  for (;;) {
    const at = bytes.indexOf(0xff, offset);
    if (at === -1) return malformed();
    let after = at + 1;
    while (bytes[after] === 0xff) after++;
    const code = bytes[after];
    if (code === undefined) return malformed();
    if (code !== 0 && (code < 0xd0 || code > 0xd7)) return at;
    offset = after + 1;
  }
}

function jpegOrientation(data: Buffer): Buffer | undefined {
  const orientation = orientationOnly(data);
  if (!orientation) return undefined;
  const marker = Buffer.from([0xff, APP1, 0, 0]);
  marker.writeUInt16BE(orientation.length + 2, 2);
  return Buffer.concat([marker, orientation]);
}

function keepSegment(marker: number, data: Buffer): boolean {
  if (marker === COMMENT) return false;
  if (marker === APP0) return data.toString('latin1', 0, 5) === 'JFIF\0';
  if (marker === APP2) return data.toString('latin1', 0, 12) === 'ICC_PROFILE\0';
  if (marker === APP14) return data.toString('latin1', 0, 5) === 'Adobe';
  return marker < APP0 || marker > APP15;
}

function segmentEnd(bytes: Buffer, marker: number, after: number): number {
  if (after + 2 > bytes.length || (marker >= 0xd0 && marker <= 0xd8) || marker === 1) return malformed();
  const length = bytes.readUInt16BE(after);
  if (length < 2 || after + length > bytes.length) return malformed();
  return after + length;
}

export function stripJpeg(bytes: Buffer): Buffer {
  const chunks = [bytes.subarray(0, 2)];
  let offset = 2;
  let exifSeen = false;
  let scanned = false;
  while (offset < bytes.length) {
    const { marker, after } = markerAt(bytes, offset);
    if (marker === EOI) {
      if (!scanned || after !== bytes.length) return malformed();
      return Buffer.concat([...chunks, bytes.subarray(offset)]);
    }
    const end = segmentEnd(bytes, marker, after);
    const data = bytes.subarray(after + 2, end);
    if (marker === APP1 && isExif(data)) {
      if (exifSeen) return malformed();
      exifSeen = true;
      const orientation = jpegOrientation(data);
      if (orientation) chunks.push(orientation);
    } else if (keepSegment(marker, data)) {
      chunks.push(bytes.subarray(offset, end));
    }
    offset = end;
    if (marker === SOS) {
      scanned = true;
      offset = scanEnd(bytes, end);
      chunks.push(bytes.subarray(end, offset));
    }
  }
  return malformed();
}
