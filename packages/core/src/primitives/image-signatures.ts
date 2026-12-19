/** ISO-BMFF family tag; AVIF still requires its own major or compatible brand below. */
function hasIsoBmffFtypTag({ body }: { body: Uint8Array }): boolean {
  return body.length >= 8 && new TextDecoder().decode(body.slice(4, 8)) === 'ftyp';
}

/** AVIF still-image and image-sequence brands. */
const AVIF_FTYP_BRANDS = ['avif', 'avis'] as const;
const FTYP_MAJOR_BRAND_OFFSET = 8;
/** Compatible brands follow the major brand (offset 8) and 4-byte minor version (offset 12). */
const FTYP_COMPATIBLE_BRANDS_OFFSET = 16;
/** Bound on the compatible-brand list scan — real `ftyp` boxes carry a handful, never dozens. */
const MAX_SCANNED_COMPATIBLE_BRANDS = 16;

function hasAvifBrandAt({ body, offset }: { body: Uint8Array; offset: number }): boolean {
  return body.length >= offset + 4
    && AVIF_FTYP_BRANDS.some((brand) => new TextDecoder().decode(body.slice(offset, offset + 4)) === brand);
}

/** The `ftyp` box's declared end offset (big-endian size at bytes 0-3), clamped to the bytes
 * actually present so a truncated or size-inflating file can never push the brand scan past the
 * captured signature window.
 *
 * Exported so its short-body bounds guard can be exercised directly: {@link hasAvifSignature}, its
 * only caller, already requires 8 bytes before calling it, so no call through that path can reach
 * the guard — but the guard is what keeps this function safe on its own and stays. */
export function ftypBoxEnd({ body }: { readonly body: Uint8Array }, _optional: Record<string, never> = {}): number {
  if (body.length < FTYP_MAJOR_BRAND_OFFSET) return 0;
  const declared = ((body[0]! << 24) | (body[1]! << 16) | (body[2]! << 8) | body[3]!) >>> 0;
  return Math.min(declared, body.length);
}

/** Identifies AVIF by major or compatible brand, before any generic ISO-BMFF fallback.
 * The declared box size, available prefix and 16-brand cap bound every compatible-brand read.
 * HEIC remains unrecognized because neither of its brands identifies AVIF.
 */
export function hasAvifSignature({ body }: { readonly body: Uint8Array }, _optional: Record<string, never> = {}): boolean {
  if (!hasIsoBmffFtypTag({ body })) return false;
  if (hasAvifBrandAt({ body, offset: FTYP_MAJOR_BRAND_OFFSET })) return true;

  const boxEnd = ftypBoxEnd({ body });
  for (let index = 0; index < MAX_SCANNED_COMPATIBLE_BRANDS; index++) {
    const offset = FTYP_COMPATIBLE_BRANDS_OFFSET + index * 4;
    if (offset + 4 > boxEnd) return false;
    if (hasAvifBrandAt({ body, offset })) return true;
  }
  return false;
}

/**
 * Bytes of leading signature needed to recognize every supported image. WEBP's marker ends at byte 12; AVIF
 * needs more — {@link hasAvifSignature}'s compatible-brand scan can read as far as
 * `FTYP_COMPATIBLE_BRANDS_OFFSET + MAX_SCANNED_COMPATIBLE_BRANDS * 4` (a great many real AVIF
 * files declare the generic `mif1` major brand and name `avif` only in the compatible-brand list —
 * see that function's doc), so this is sized to that worst case rather than to the smallest format.
 */
export const SIGNATURE_BYTES = FTYP_COMPATIBLE_BRANDS_OFFSET + MAX_SCANNED_COMPATIBLE_BRANDS * 4;

/** The complete PNG signature includes the CR/LF and control-byte corruption markers. */
const PNG_SIGNATURE_PREFIX: readonly number[] = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** `true` when `body`'s first 8 bytes are the PNG signature. */
export function hasPngSignature({ body }: { readonly body: Uint8Array }, _optional: Record<string, never> = {}): boolean {
  return body.length >= 8 && PNG_SIGNATURE_PREFIX.every((byte, index) => body[index] === byte);
}

/** `true` when `body`'s first 3 bytes are the JPEG start-of-image marker. */
export function hasJpegSignature({ body }: { readonly body: Uint8Array }, _optional: Record<string, never> = {}): boolean {
  return body.length >= 3
    && body[0] === 0xff
    && body[1] === 0xd8
    && body[2] === 0xff;
}

/** `true` when `body`'s first 6 bytes spell either GIF version tag. */
export function hasGifSignature({ body }: { readonly body: Uint8Array }, _optional: Record<string, never> = {}): boolean {
  const signature = new TextDecoder().decode(body.slice(0, 6));
  return signature === 'GIF87a' || signature === 'GIF89a';
}

/** `true` when `body` opens with a RIFF container whose form type is WEBP. */
export function hasWebpSignature({ body }: { readonly body: Uint8Array }, _optional: Record<string, never> = {}): boolean {
  return body.length >= 12
    && new TextDecoder().decode(body.slice(0, 4)) === 'RIFF'
    && new TextDecoder().decode(body.slice(8, 12)) === 'WEBP';
}


/** Reads dimensions from a complete leading IHDR chunk. Does not validate or decode image data. */
export function readPngDimensions({ body }: { readonly body: Uint8Array }): { width: number; height: number } | undefined {
  // The first chunk must be a 13-byte IHDR with room for its CRC.
  if (body.length < 33 || !hasPngSignature({ body })) return undefined;
  const header = new DataView(body.buffer, body.byteOffset, 33);
  if (header.getUint32(8) !== 13 || header.getUint32(12) !== 0x49484452) return undefined;
  const width = header.getUint32(16);
  const height = header.getUint32(20);
  return width > 0 && height > 0 && width <= 0x7fffffff && height <= 0x7fffffff
    ? { width, height } : undefined;
}

const JPEG_HEADER_BUDGET = 256 * 1024;
const JPEG_FRAME_MARKERS: readonly number[] = [0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf];

function readJpegFrame(header: DataView, offset: number, length: number): { width: number; height: number } | undefined {
  // Each component requires a three-byte descriptor inside the frame.
  if (length < 8) return undefined;
  const components = header.getUint8(offset + 7);
  if (components === 0 || length !== 8 + 3 * components) return undefined;
  const height = header.getUint16(offset + 3);
  const width = header.getUint16(offset + 5);
  // A zero height defers dimensions into the encoded scan, which this reader never enters.
  return width > 0 && height > 0 ? { width, height } : undefined;
}

function readJpegSegmentMarker(header: DataView, offset: number): number {
  // JPEG permits repeated FF fill bytes ahead of a marker.
  if (header.getUint8(offset) !== 0xff) return header.byteLength;
  do { offset++; } while (offset < header.byteLength && header.getUint8(offset) === 0xff);
  return offset;
}

function isJpegHeaderMarker(marker: number): boolean {
  // Skip standalone markers and stop before start-of-scan or end-of-image.
  return marker >= 0xc0 && (marker < 0xd0 || marker > 0xda);
}

/** Reads a JPEG frame header within the first 256 KiB without decoding the image. */
export function readJpegDimensions({ body }: { readonly body: Uint8Array }): { width: number; height: number } | undefined {
  if (!hasJpegSignature({ body })) return undefined;
  const header = new DataView(body.buffer, body.byteOffset, Math.min(body.byteLength, JPEG_HEADER_BUDGET));
  let offset = 2;
  while (offset < header.byteLength) {
    const markerOffset = readJpegSegmentMarker(header, offset);
    // Require a marker and its full length field before reading either.
    if (markerOffset + 3 > header.byteLength) break;
    const marker = header.getUint8(markerOffset);
    // Only length-bearing pre-scan segments are relevant.
    if (!isJpegHeaderMarker(marker)) break;
    offset = markerOffset + 1;
    const length = header.getUint16(offset);
    if (length < 2 || offset + length > header.byteLength) break;
    if (JPEG_FRAME_MARKERS.includes(marker)) return readJpegFrame(header, offset, length);
    offset += length;
  }
  return undefined;
}
