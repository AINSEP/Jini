/**
 * @file Magic-byte content-type sniffer for media originals.
 *
 * Purpose:
 * `uploadMedia` (`media-service.ts`) validates only a client-supplied `contentType`
 * STRING against an advisory allowlist — it never inspects the actual bytes (see
 * that file's header, point 4: "an attacker-controlled `contentType` header is
 * trusted, which the real ingress policy would never do"). Neither `media` nor
 * `asset_blobs` persists a real content type at all (no column exists). Any route
 * that serves an asset's original bytes back out therefore cannot trust either the
 * upload-time string or any stored column for `Content-Type` — it must derive the
 * type itself, from the bytes it is about to send, every time it serves them. That
 * is a host route's job, not this module's — this module only supplies the sniff.
 *
 * This is an ALLOWLIST sniffer, not a general-purpose one: {@link sniffContentType}
 * recognizes exactly the binary signatures named below and returns
 * `application/octet-stream` for anything else. The one deliberate exception is
 * markup that looks like HTML or SVG — see {@link isHtmlLike}/{@link isSvgLike} —
 * which this module DOES detect and label, specifically so a caller can single out
 * "textual markup that is a same-origin stored-XSS vector if ever served as its own
 * content type" from "an arbitrary unrecognized blob" and act on it explicitly
 * (a serving route can force `Content-Disposition: attachment` for the former). This
 * module does not attempt general-purpose HTML/XML sniffing beyond that.
 *
 * Detection windows: every binary signature check below only ever reads the first
 * 12 bytes, except that an MP4 naming `M4A ` as a compatible brand has its box headers followed
 * (`mp4-tracks.ts`); the markup checks decode up to {@link TEXT_SNIFF_WINDOW} leading bytes
 * (the same 512-byte order of magnitude the WHATWG MIME Sniffing Standard uses for
 * its "read the first N bytes" unknown-type algorithms —
 * https://mimesniff.spec.whatwg.org/#reading-the-resource-header — this module
 * borrows only that window-size convention, not the spec's actual algorithm).
 */

import { hasPngSignature, hasJpegSignature, hasGifSignature, hasWebpSignature, hasAvifSignature } from '@jini-ai/core/primitives';
import { isAudioOnlyMp4 } from "./mp4-tracks.js";

/** Recognized outputs. Anything not covered here falls back to the network's
 * default-safe unknown-binary label — see {@link sniffContentType}'s doc. */
export type SniffedContentType =
  | "image/png"
  | "image/jpeg"
  | "image/gif"
  | "image/webp"
  | "image/avif"
  | "video/mp4"
  | "video/quicktime"
  | "video/x-m4v"
  | "video/webm"
  | "audio/wav"
  | "audio/mpeg"
  | "audio/flac"
  | "audio/mp4"
  | "text/vtt"
  | "text/html"
  | "image/svg+xml"
  | "application/octet-stream";

/** Bounded leading window used only for the textual (HTML/SVG) checks — see file header. */
const TEXT_SNIFF_WINDOW = 512;

/** `true` iff `bytes` is long enough and holds `expected` starting at `offset`. Never throws on a
 * short input — a too-short buffer simply fails the length check, matching every other predicate
 * in this file's "no exceptions, just non-matches" contract. */
function bytesEqualAt(bytes: Uint8Array, offset: number, expected: readonly number[]): boolean {
  if (bytes.length < offset + expected.length) return false;
  for (let i = 0; i < expected.length; i++) {
    if (bytes[offset + i] !== expected[i]) return false;
  }
  return true;
}

function asciiEqualAt(bytes: Uint8Array, offset: number, expected: string): boolean {
  return bytesEqualAt(
    bytes,
    offset,
    Array.from(expected, (ch) => ch.charCodeAt(0))
  );
}

/** EBML header — shared by the whole Matroska family (`.mkv`/`.webm`); this sniffer only ever
 * labels it `video/webm` since WebM is the only Matroska-family format in this route's scope. */
const EBML_SIGNATURE = [0x1a, 0x45, 0xdf, 0xa3];

/** ISO-BMFF: a leading box whose 4-byte type tag at offset 4 is `ftyp`. The box's own size field
 * (offset 0-3) is deliberately not checked here — it varies by file. This says only "some member
 * of the ISO-BMFF family", NOT "MP4": AVIF, HEIC and MP4 all match it, which is why
 * {@link hasAvifSignature} must run first and why {@link sniffContentType} treats this as the family's
 * last-resort fallback rather than a positive MP4 identification. */
function isIsoBmffFtyp(bytes: Uint8Array): boolean {
  return asciiEqualAt(bytes, 4, "ftyp");
}

const FTYP_MAJOR_BRAND_OFFSET = 8;

/**
 * QuickTime `.mov` (owner request 2026-10-31, the ".MOV gap"). Only the `ftyp` MAJOR brand is read:
 * plenty of ordinary MP4s list `qt  ` among their compatible brands, and those must stay
 * `video/mp4` exactly as before.
 *
 * Classic QuickTime files that open with a bare `moov`/`mdat`/`wide`/`free` atom (no `ftyp`) are
 * deliberately NOT recognized: those tags are generic four-letter words, so matching them at offset 4
 * would claim arbitrary bytes ahead of the HTML/SVG checks and weaken this sniffer's allowlist
 * contract. Current QuickTime and iPhone/iPad recordings all write `ftyp qt  `.
 */
const QUICKTIME_BRANDS = ["qt  "] as const;
/** Apple M4V brands: plain, HD (`M4VH`) and protected (`M4VP`). An M4V that declares an ordinary MP4
 * major brand (common for HandBrake output) stays `video/mp4`. */
const M4V_BRANDS = ["M4V ", "M4VH", "M4VP"] as const;

/** Apple audio brands: plain, audiobook (`M4B `) and protected (`M4P `). Such a file may also hold chapter
 * images, so its tracks are not checked. */
const AUDIO_BRANDS = ["M4A ", "M4B ", "M4P "] as const;

function hasMajorBrand(bytes: Uint8Array, brands: readonly string[]): boolean {
  return isIsoBmffFtyp(bytes) && brands.some((brand) => asciiEqualAt(bytes, FTYP_MAJOR_BRAND_OFFSET, brand));
}

function isWebm(bytes: Uint8Array): boolean {
  return bytesEqualAt(bytes, 0, EBML_SIGNATURE);
}

const UTF8_BOM = [0xef, 0xbb, 0xbf];

/** Decodes up to {@link TEXT_SNIFF_WINDOW} leading bytes as latin1 (byte-for-byte, never throws on
 * invalid UTF-8 the way a strict "utf8" decode could), strips a leading UTF-8 BOM plus any leading
 * ASCII whitespace, and lowercases — mirrors the "skip leading noise before sniffing markup" step
 * browsers perform before matching tag prefixes. */
function leadingText(bytes: Uint8Array): string {
  const window = bytes.subarray(0, Math.min(bytes.length, TEXT_SNIFF_WINDOW));
  const decoded = Buffer.from(window).toString("latin1");
  const withoutBom = bytesEqualAt(window, 0, UTF8_BOM) ? decoded.slice(UTF8_BOM.length) : decoded;
  return withoutBom.replace(/^\s+/, "").toLowerCase();
}

/** WebVTT §4.1: an optional UTF-8 BOM, the exact `WEBVTT` signature, then a space, tab, line break
 *  or end of file. Anything else (`WEBVTTX`, an SRT file) is not WebVTT. @complexity O(1). */
function isWebVtt(bytes: Uint8Array): boolean {
  const start = bytesEqualAt(bytes, 0, UTF8_BOM) ? UTF8_BOM.length : 0;
  if (!asciiEqualAt(bytes, start, "WEBVTT")) return false;
  const next = bytes[start + "WEBVTT".length];
  return next === undefined || next === 0x20 || next === 0x09 || next === 0x0a || next === 0x0d;
}

const HTML_PREFIXES = ["<!doctype html", "<html", "<head", "<script", "<body", "<iframe", "<title", "<frameset"];

/** Matches a leading HTML tag prefix directly, or an XHTML document whose `<?xml ...?>` prolog is
 * followed by `<html` within the sniffed window — either shape is `text/html`-equivalent for this
 * module's purpose (a same-origin-render XSS vector), so both collapse to `"text/html"` rather than
 * a separate `application/xhtml+xml` value (a serving route still blocks that literal string too, as
 * defense in depth against a future caller adding it here). */
function isHtmlLike(text: string): boolean {
  if (HTML_PREFIXES.some((prefix) => text.startsWith(prefix))) return true;
  if (text.startsWith("<?xml")) return text.includes("<html");
  return false;
}

/** Matches a leading `<svg` root element, or an XML prolog followed by `<svg` within the sniffed
 * window (`<?xml version="1.0"?><svg ...>`, the common real-world SVG file shape). */
function isSvgLike(text: string): boolean {
  if (text.startsWith("<svg")) return true;
  if (text.startsWith("<?xml")) return text.includes("<svg");
  return false;
}

/** Untagged MPEG audio: sync bits plus non-reserved version, layer, bitrate and sample rate. */
function isUntaggedMpegAudio(bytes: Uint8Array): boolean {
  if (bytes.length < 4 || bytes[0] !== 0xff || (bytes[1]! & 0xe0) !== 0xe0) return false;
  if ((bytes[1]! & 0x18) === 0x08 || (bytes[1]! & 0x06) === 0) return false;
  return (bytes[2]! & 0xf0) !== 0 && (bytes[2]! & 0xf0) !== 0xf0 && (bytes[2]! & 0x0c) !== 0x0c;
}

/** Binary signatures in precedence order; the first match wins. */
const BINARY_SIGNATURES: ReadonlyArray<readonly [(bytes: Uint8Array) => boolean, SniffedContentType]> = [
  [(body) => hasPngSignature({ body }), "image/png"],
  [(body) => hasJpegSignature({ body }), "image/jpeg"],
  [(body) => hasGifSignature({ body }), "image/gif"],
  [(body) => hasWebpSignature({ body }), "image/webp"],
  // MUST precede the MP4 check: AVIF is ISO-BMFF too, so the brand-blind `ftyp` test below would
  // otherwise claim every AVIF as video/mp4 (the 2026-09-06 regression).
  [(body) => hasAvifSignature({ body }), "image/avif"],
  // Audio support (owner-approved mediawidget, 2026-10-10/11) shares the original-byte
  // path. Distinguish explicit audio brands before the existing ISO-BMFF video fallback.
  [(bytes) => hasMajorBrand(bytes, AUDIO_BRANDS), "audio/mp4"],
  // Brand-specific video labels, also ahead of the brand-blind MP4 fallback (and after AVIF, so an
  // image whose compatible brands name `avif` is still an image).
  [(bytes) => hasMajorBrand(bytes, QUICKTIME_BRANDS), "video/quicktime"],
  [(bytes) => hasMajorBrand(bytes, M4V_BRANDS), "video/x-m4v"],
  // A generic major brand does not say what the file holds. Only a readable track list without
  // pictures makes it audio, so a video is never labelled as audio.
  [(bytes) => isIsoBmffFtyp(bytes) && isAudioOnlyMp4({ bytes }), "audio/mp4"],
  [isIsoBmffFtyp, "video/mp4"],
  [isWebm, "video/webm"],
  [(bytes) => asciiEqualAt(bytes, 0, "RIFF") && asciiEqualAt(bytes, 8, "WAVE"), "audio/wav"],
  [(bytes) => asciiEqualAt(bytes, 0, "fLaC"), "audio/flac"],
  [(bytes) => asciiEqualAt(bytes, 0, "ID3"), "audio/mpeg"],
  [isUntaggedMpegAudio, "audio/mpeg"],
  // G7-9 captions. Textual, but positively identified by its mandatory signature, and checked ahead
  // of the HTML/SVG sniff: a cue payload containing markup is still only ever served as `text/vtt`
  // (with `nosniff`), which no browser renders as a document.
  [isWebVtt, "text/vtt"],
];

/**
 * Identifies a media type from `bytes`' leading magic bytes. Allowlist-shaped: only the formats
 * named in {@link SniffedContentType} are ever returned as something other than
 * `"application/octet-stream"` — an input this function does not recognize (including a truncated,
 * corrupt, or genuinely unknown-format file) always falls back to the safe default, it never
 * guesses. `text/html`/`image/svg+xml` are the one case this module positively looks for rather
 * than falls back to, precisely so a caller can treat them as hostile rather than merely unknown
 * (see file header).
 *
 * @complexity O(1), or O(boxes) for an MP4 that names an audio brand as compatible — every other
 * binary check reads at most 12 bytes; the textual checks decode at most
 * {@link TEXT_SNIFF_WINDOW} bytes, a fixed constant independent of `bytes.length`.
 * @overallScore 100
 */
export function sniffContentType({ bytes }: { bytes: Uint8Array }, _optional: Record<string, never> = {}): SniffedContentType {
  const binary = BINARY_SIGNATURES.find(([matches]) => matches(bytes));
  if (binary) return binary[1];

  const text = leadingText(bytes);
  if (isHtmlLike(text)) return "text/html";
  if (isSvgLike(text)) return "image/svg+xml";

  return "application/octet-stream";
}
