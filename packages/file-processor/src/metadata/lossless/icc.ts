import { malformed } from './errors.js';

const HEADER_SIZE = 128;
const TAG_SIZE = 12;

function tagRanges(profile: Buffer, tableEnd: number): { start: number; end: number }[] {
  const ranges = [];
  for (let at = HEADER_SIZE + 4; at < tableEnd; at += TAG_SIZE) {
    const start = profile.readUInt32BE(at + 4);
    const size = profile.readUInt32BE(at + 8);
    if (start < tableEnd || start % 4 !== 0 || size < 8 || start + size > profile.length) return malformed();
    ranges.push({ start, end: start + size });
  }
  return ranges.sort((a, b) => a.start - b.start || a.end - b.end);
}

function assertPadding(profile: Buffer, start: number, end: number): void {
  if (profile.subarray(start, end).some(byte => byte !== 0)) malformed();
}

/** Check the envelope before retaining an opaque colour profile byte for byte. */
export function assertIccProfile(profile: Buffer): void {
  if (profile.length < HEADER_SIZE + 4 || profile.readUInt32BE(0) !== profile.length) malformed();
  if (profile.toString('latin1', 36, 40) !== 'acsp') malformed();
  const count = profile.readUInt32BE(HEADER_SIZE);
  const tableEnd = HEADER_SIZE + 4 + count * TAG_SIZE;
  if (count > 65_536 || tableEnd > profile.length) malformed();
  assertPadding(profile, 100, HEADER_SIZE);

  let previous = { start: tableEnd, end: tableEnd };
  for (const range of tagRanges(profile, tableEnd)) {
    // Different tag signatures may refer to the exact same data.
    if (range.start === previous.start && range.end === previous.end) continue;
    if (range.start < previous.end) malformed();
    assertPadding(profile, previous.end, range.start);
    previous = range;
  }
  assertPadding(profile, previous.end, profile.length);
}
