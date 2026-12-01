import { expect, test } from 'vitest';
import {
  ftypBoxEnd, hasAvifSignature, hasGifSignature, hasJpegSignature,
  hasPngSignature, hasWebpSignature, SIGNATURE_BYTES,
} from '../image-signatures.js';

function ftyp({ major = 'mif1', compatible = [], declaredSize }: {
  major?: string; compatible?: readonly string[]; declaredSize?: number;
}): Uint8Array {
  const body = new Uint8Array(16 + compatible.length * 4);
  new DataView(body.buffer).setUint32(0, declaredSize ?? body.length, false);
  body.set(new TextEncoder().encode('ftyp'), 4);
  body.set(new TextEncoder().encode(major), 8);
  compatible.forEach((brand, index) => body.set(new TextEncoder().encode(brand), 16 + index * 4));
  return body;
}

test.each(['avif', 'avis'])('recognizes the %s major brand', (major) => {
  expect(hasAvifSignature({ body: ftyp({ major }) })).toBe(true);
});

test.each(['avif', 'avis'])('recognizes %s after unrelated compatible brands', (brand) => {
  expect(hasAvifSignature({ body: ftyp({ compatible: ['mif1', 'heic', brand] }) })).toBe(true);
});

test('requires the ftyp container tag and a complete major brand', () => {
  const wrongTag = ftyp({ major: 'avif' });
  wrongTag[4] = 0;
  expect(hasAvifSignature({ body: wrongTag })).toBe(false);
  const valid = ftyp({ major: 'avif' });
  for (const length of [0, 7, 8, 11]) {
    expect(hasAvifSignature({ body: valid.slice(0, length) }), `length ${length}`).toBe(false);
  }
  expect(hasAvifSignature({ body: valid.slice(0, 12) })).toBe(true);
});

test('does not mistake generic ISO-BMFF or HEIC brands for AVIF', () => {
  expect(hasAvifSignature({ body: ftyp({}) })).toBe(false);
  expect(hasAvifSignature({ body: ftyp({ major: 'heic', compatible: ['mif1', 'heix', 'heic'] }) })).toBe(false);
});

test('includes a compatible brand ending exactly at the declared box boundary', () => {
  expect(hasAvifSignature({ body: ftyp({ compatible: ['avif'], declaredSize: 20 }) })).toBe(true);
  expect(hasAvifSignature({ body: ftyp({ compatible: ['avif'], declaredSize: 19 }) })).toBe(false);
  expect(hasAvifSignature({ body: ftyp({ compatible: ['avif'], declaredSize: 16 }) })).toBe(false);
});

test('never scans a partial compatible brand even when the declared size is inflated', () => {
  const body = ftyp({ compatible: ['avif'], declaredSize: 0xffffffff });
  expect(hasAvifSignature({ body: body.slice(0, 19) })).toBe(false);
  expect(hasAvifSignature({ body })).toBe(true);
});

test('accepts the sixteenth compatible brand and ignores the seventeenth', () => {
  expect(SIGNATURE_BYTES).toBe(80);
  const prefix = Array.from({ length: 15 }, () => 'mif1');
  expect(hasAvifSignature({ body: ftyp({ compatible: [...prefix, 'avif'] }) })).toBe(true);
  expect(hasAvifSignature({ body: ftyp({ compatible: [...prefix, 'mif1', 'avif'] }) })).toBe(false);
});

test('reads an unsigned big-endian box size and clamps it to captured bytes', () => {
  expect(ftypBoxEnd({ body: new Uint8Array(7) })).toBe(0);
  expect(ftypBoxEnd({ body: ftyp({ declaredSize: 0 }) })).toBe(0);
  expect(ftypBoxEnd({ body: ftyp({ declaredSize: 12 }) })).toBe(12);
  expect(ftypBoxEnd({ body: ftyp({ declaredSize: 16 }) })).toBe(16);
  expect(ftypBoxEnd({ body: ftyp({ declaredSize: 0x80000000 }) })).toBe(16);
  expect(ftypBoxEnd({ body: ftyp({ declaredSize: 0xffffffff }) })).toBe(16);
});

test('requires every PNG signature byte, including corruption markers', () => {
  const signature = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
  expect(hasPngSignature({ body: signature })).toBe(true);
  expect(hasPngSignature({ body: Uint8Array.of(...signature, 42) })).toBe(true);
  expect(hasPngSignature({ body: signature.slice(0, 7) })).toBe(false);
  for (const index of signature.keys()) {
    const corrupt = signature.slice();
    corrupt[index] = 0;
    expect(hasPngSignature({ body: corrupt }), `byte ${index}`).toBe(false);
  }
});

test('requires all three JPEG marker bytes in order', () => {
  const signature = Uint8Array.of(0xff, 0xd8, 0xff);
  expect(hasJpegSignature({ body: signature })).toBe(true);
  expect(hasJpegSignature({ body: Uint8Array.of(...signature, 0xe0) })).toBe(true);
  expect(hasJpegSignature({ body: signature.slice(0, 2) })).toBe(false);
  for (const index of signature.keys()) {
    const corrupt = signature.slice();
    corrupt[index] = 0;
    expect(hasJpegSignature({ body: corrupt }), `byte ${index}`).toBe(false);
  }
});

test.each(['GIF87a', 'GIF89a'])('accepts the complete %s tag with or without image payload', (tag) => {
  const encoder = new TextEncoder();
  expect(hasGifSignature({ body: encoder.encode(tag) })).toBe(true);
  expect(hasGifSignature({ body: encoder.encode(`${tag}payload`) })).toBe(true);
});

test.each(['', 'GIF89', 'GIF88a', 'gif89a', 'xGIF89a'])('rejects the invalid GIF tag %j', (tag) => {
  expect(hasGifSignature({ body: new TextEncoder().encode(tag) })).toBe(false);
});

test('requires both WEBP markers and leaves the RIFF size bytes unconstrained', () => {
  const signature = new TextEncoder().encode('RIFF1234WEBP');
  expect(hasWebpSignature({ body: signature })).toBe(true);
  expect(hasWebpSignature({ body: new TextEncoder().encode('RIFFabcdWEBPpayload') })).toBe(true);
  expect(hasWebpSignature({ body: signature.slice(0, 11) })).toBe(false);
  for (const index of [0, 1, 2, 3, 8, 9, 10, 11]) {
    const corrupt = signature.slice();
    corrupt[index] = 0;
    expect(hasWebpSignature({ body: corrupt }), `byte ${index}`).toBe(false);
  }
});
