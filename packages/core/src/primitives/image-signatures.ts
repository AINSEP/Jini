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

