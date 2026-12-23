import { crc32 } from 'node:zlib';
import sharp from 'sharp';
import { expect, it } from 'vitest';
import { stripImageMetadataLosslessly } from '../src/metadata/image.js';

const image = () => sharp({
  create: { width: 4, height: 3, channels: 3, background: '#126789' },
});

function pngTextChunk(text: string): Buffer {
  const data = Buffer.from(text);
  const chunk = Buffer.alloc(data.length + 12);
  chunk.writeUInt32BE(data.length);
  chunk.write('tEXt', 4);
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  return chunk;
}

it('removes PNG text and GIF comments without changing any other container bytes', async () => {
  const png = await image().png().toBuffer();
  const pngWithText = Buffer.concat([png.subarray(0, 33), pngTextChunk('Comment\0Private note'), png.subarray(33)]);
  const gif = await image().gif().toBuffer();
  const gifWithText = Buffer.concat([gif.subarray(0, -1), Buffer.from([0x21, 0xfe, 4]), Buffer.from('note'), Buffer.from([0]), gif.subarray(-1)]);
  expect(Buffer.from(await stripImageMetadataLosslessly({ bytes: pngWithText }))).toEqual(png);
  expect(Buffer.from(await stripImageMetadataLosslessly({ bytes: gifWithText }))).toEqual(gif);
  pngWithText[42] = (pngWithText[42] ?? 0) ^ 1;
  await expect(stripImageMetadataLosslessly({ bytes: pngWithText })).rejects.toThrow('Invalid or unsupported image data');
  await expect(stripImageMetadataLosslessly({ bytes: gifWithText.subarray(0, -1) })).rejects.toThrow('Invalid or unsupported image data');
});

function pictureBytes(bytes: Buffer, format: 'jpeg' | 'webp'): Buffer {
  if (format === 'jpeg') return bytes.subarray(bytes.indexOf(Buffer.from([0xff, 0xda])));
  for (let at = 12; at + 8 <= bytes.length;) {
    const length = bytes.readUInt32LE(at + 4);
    if (bytes.toString('ascii', at, at + 4) === 'VP8 ') return bytes.subarray(at, at + 8 + length);
    at += 8 + length + (length % 2);
  }
  throw new Error('Expected WebP frame');
}

it.each(['jpeg', 'webp'] as const)('preserves %s picture bytes, EXIF orientation and profile while dropping camera fields', async format => {
  const before = await image().withMetadata({ orientation: 6 }).withExifMerge({ IFD0: { Make: 'Example Camera' } })
    .toFormat(format).toBuffer();
  const after = Buffer.from(await stripImageMetadataLosslessly({ bytes: before }));
  const original = await sharp(before).metadata();
  const sanitized = await sharp(after).metadata();
  expect(original.exif?.includes(Buffer.from('Example Camera'))).toBe(true);
  expect(sanitized.exif?.includes(Buffer.from('Example Camera'))).toBe(false);
  expect(sanitized.orientation).toBe(6);
  expect(original.icc).toBeDefined();
  expect(sanitized.icc).toEqual(original.icc);
  expect(pictureBytes(after, format)).toEqual(pictureBytes(before, format));
  await expect(stripImageMetadataLosslessly({ bytes: before.subarray(0, -1) })).rejects.toThrow();
});
