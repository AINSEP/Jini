import { malformed } from './errors.js';
import { drop, isExif, scrubExif, trimmed, type Scrub } from './exif.js';
import { assertIccProfile } from './icc.js';

const APP0 = 0xe0;
const APP1 = 0xe1;
const APP2 = 0xe2;
const APP14 = 0xee;
const APP15 = 0xef;
const EOI = 0xd9;
const SOS = 0xda;
const COMMENT = 0xfe;
/** JFIF up to and including the thumbnail's width and height. */
const JFIF_HEADER = 14;
const ADOBE_LENGTH = 12;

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

function jpegExif(data: Buffer, scrub: Scrub): Buffer | undefined {
  const orientation = scrubExif(data, scrub);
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
  if (marker >= APP0 && marker <= APP15) return false;
  // Only JPEG coding markers have defined semantics outside the application range.
  if (marker < 0xc0 || marker === 0xc8 || marker > 0xdf) return malformed();
  return true;
}

/** A thumbnail is a second copy of the picture, maybe from before a crop, so only the header stays. */
function jfifSegment(data: Buffer, segment: Buffer, scrub: Scrub): Buffer {
  if (data.length !== JFIF_HEADER + 3 * data[12]! * data[13]!) return malformed();
  if (data.length === JFIF_HEADER) return segment;
  drop(scrub, 'JFIF thumbnail');
  return Buffer.concat([Buffer.from([0xff, APP0, 0, JFIF_HEADER + 2]), data.subarray(0, 12), Buffer.alloc(2)]);
}

function segmentEnd(bytes: Buffer, marker: number, after: number): number {
  if (after + 2 > bytes.length || (marker >= 0xd0 && marker <= 0xd8) || marker === 1) return malformed();
  const length = bytes.readUInt16BE(after);
  if (length < 2 || after + length > bytes.length) return malformed();
  return after + length;
}

function jpegSegment(bytes: Buffer, start: number) {
  const { marker, after } = markerAt(bytes, start);
  if (marker === EOI) return { marker, data: Buffer.alloc(0), end: after };
  const end = segmentEnd(bytes, marker, after);
  const data = bytes.subarray(after + 2, end);
  return { marker, data, end: marker === SOS ? scanEnd(bytes, end) : end };
}

interface JpegMetadata {
  exif: boolean;
  profileCount: number;
  profileParts: Map<number, Buffer>;
}

function rememberProfilePart(data: Buffer, metadata: JpegMetadata): void {
  const index = data[12];
  const total = data[13];
  if (data.length < 15 || !index || !total || index > total) malformed();
  if (metadata.profileCount && metadata.profileCount !== total) malformed();
  if (metadata.profileParts.has(index)) malformed();
  metadata.profileCount = total;
  metadata.profileParts.set(index, data.subarray(14));
}

function assertJpegProfile(metadata: JpegMetadata): void {
  const { profileCount, profileParts } = metadata;
  if (!profileCount) return;
  if (profileCount !== profileParts.size) malformed();
  const parts = Array.from({ length: profileCount }, (_, index) => profileParts.get(index + 1) ?? malformed());
  assertIccProfile(Buffer.concat(parts));
}

function dropSegment(marker: number, scrub: Scrub): undefined {
  return drop(scrub, marker === COMMENT ? 'JPEG comment' : `JPEG APP${marker - APP0}`);
}

function jpegOutputSegment(marker: number, data: Buffer, buffer: Buffer, seen: JpegMetadata, scrub: Scrub): Buffer | undefined {
  if (marker === APP1 && isExif(data)) {
    // Readers use the first EXIF block, so a later one is only leftover metadata.
    if (seen.exif) return drop(scrub, 'second EXIF block');
    seen.exif = true;
    return jpegExif(data, scrub);
  }
  if (!keepSegment(marker, data)) return dropSegment(marker, scrub);
  if (marker === APP0) return jfifSegment(data, buffer, scrub);
  if (marker === APP2) rememberProfilePart(data, seen);
  if (marker === APP14 && data.length !== ADOBE_LENGTH) return malformed();
  return buffer;
}

function finishJpeg(endMarker: Buffer, scanned: boolean, chunks: Buffer[], seen: JpegMetadata): Buffer {
  if (!scanned) return malformed();
  assertJpegProfile(seen);
  return Buffer.concat([...chunks, endMarker]);
}

export function stripJpeg(bytes: Buffer, scrub: Scrub): Buffer {
  const chunks = [bytes.subarray(0, 2)];
  const seen: JpegMetadata = { exif: false, profileCount: 0, profileParts: new Map() };
  let scanned = false;
  let segments = 0;
  for (let start = 2; start < bytes.length;) {
    segments += 1;
    if (segments > 65_536) return malformed();
    const { marker, data, end } = jpegSegment(bytes, start);
    if (marker === EOI) {
      trimmed(scrub, bytes.length - end);
      return finishJpeg(bytes.subarray(start, end), scanned, chunks, seen);
    }
    if (marker === SOS) scanned = true;
    const segment = jpegOutputSegment(marker, data, bytes.subarray(start, end), seen, scrub);
    if (segment) chunks.push(segment);
    start = end;
  }
  return malformed();
}
