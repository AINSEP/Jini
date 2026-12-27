import { malformed } from './errors.js';
import { drop, trimmed, type Scrub } from './exif.js';
import { assertIccProfile } from './icc.js';

function colorTableLength(flags: number): number {
  return flags & 0x80 ? 3 * (2 << (flags & 7)) : 0;
}

function subBlocksEnd(bytes: Buffer, start: number): number {
  let offset = start;
  while (offset < bytes.length) {
    const size = bytes[offset]!;
    if (size === 0) return offset + 1;
    offset += 1 + size;
  }
  return malformed();
}

function imageEnd(bytes: Buffer, start: number): number {
  if (start + 10 >= bytes.length || (bytes[start + 9]! & 0x18)) return malformed();
  const codeSize = start + 10 + colorTableLength(bytes[start + 9]!);
  const size = bytes[codeSize];
  if (size === undefined || size < 2 || size > 8) return malformed();
  return subBlocksEnd(bytes, codeSize + 1);
}

/** A looping instruction is one three-byte block, id 1 and the repeat count, then the terminator. */
function loopEnd(bytes: Buffer, start: number): number {
  if (bytes[start] !== 3 || bytes[start + 1] !== 1 || bytes[start + 4] !== 0) return malformed();
  return start + 5;
}

function assertGifProfile(bytes: Buffer, start: number, end: number): void {
  const profile = Buffer.alloc(end - start - 1);
  let written = 0;
  for (let at = start; at < end - 1;) {
    const size = bytes[at]!;
    bytes.copy(profile, written, at + 1, at + 1 + size);
    written += size;
    at += size + 1;
  }
  assertIccProfile(profile.subarray(0, written));
}

function applicationExtension(bytes: Buffer, data: number): { keep: boolean; end: number } {
  const application = bytes.toString('latin1', data, data + 11);
  if (application === 'NETSCAPE2.0' || application === 'ANIMEXTS1.0') return { keep: true, end: loopEnd(bytes, data + 11) };
  // The colour profile is the one other application block that changes how the picture looks.
  const start = data + 11;
  const end = subBlocksEnd(bytes, start);
  const keep = application === 'ICCRGBG1012';
  if (keep) assertGifProfile(bytes, start, end);
  return { keep, end };
}

function gifExtension(bytes: Buffer, start: number): { keep: boolean; end: number } {
  const label = bytes[start + 1];
  const headerSize = bytes[start + 2];
  const data = start + 3;
  if (label === 0xfe) return { keep: false, end: subBlocksEnd(bytes, start + 2) };
  if (label === 0xf9) {
    if (headerSize !== 4 || bytes[data + 4] !== 0 || (bytes[data]! & 0xe0)) return malformed();
    return { keep: true, end: data + 5 };
  }
  // Plain Text is a rendering block. Removing it would alter the picture.
  // Plain Text is a GIF rendering block, unlike a comment. Its graphics control must stay with it.
  // Refuse a file containing this block because dropping it would change the picture.
  if (label !== 0xff || headerSize !== 11) return malformed();
  return applicationExtension(bytes, data);
}

function gifBlock(bytes: Buffer, start: number): { keep: boolean; end: number; image?: true } {
  const type = bytes[start];
  if (type === 0x2c) return { keep: true, end: imageEnd(bytes, start), image: true };
  if (type === 0x21) return gifExtension(bytes, start);
  return malformed();
}

/** The block's bytes when it stays in the file. */
function keptBlock(bytes: Buffer, start: number, { keep, end }: { keep: boolean; end: number }, scrub: Scrub): Buffer | undefined {
  if (keep) return bytes.subarray(start, end);
  return drop(scrub, bytes[start + 1] === 0xfe ? 'GIF comment' : 'GIF application block');
}

export function stripGif(bytes: Buffer, scrub: Scrub): Buffer {
  if (bytes.length < 13) return malformed();
  let start = 13 + colorTableLength(bytes[10]!);
  const chunks = [bytes.subarray(0, start)];
  let hasImage = false;
  let count = 0;
  while (start < bytes.length && bytes[start] !== 0x3b) {
    count += 1;
    if (count > 65_536) return malformed();
    const block = gifBlock(bytes, start);
    const kept = keptBlock(bytes, start, block, scrub);
    if (kept) chunks.push(kept);
    if (block.image) hasImage = true;
    start = block.end;
  }
  if (!hasImage || bytes[start] !== 0x3b) return malformed();
  trimmed(scrub, bytes.length - start - 1);
  return Buffer.concat([...chunks, bytes.subarray(start, start + 1)]);
}
