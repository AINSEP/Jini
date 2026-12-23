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

function riffChunk(type: string, data: Buffer): Buffer {
  const header = Buffer.alloc(8);
  header.write(type);
  header.writeUInt32LE(data.length, 4);
  return Buffer.concat([header, data, Buffer.alloc(data.length % 2)]);
}

it('removes metadata nested inside a WebP animation frame', async () => {
  const still = await image().webp().toBuffer();
  const picture = still.subarray(12);
  // 4 by 3 canvas and frame: each size field holds the value minus one.
  const animated = (extra: Buffer) => {
    const body = Buffer.concat([
      Buffer.from('WEBP'),
      riffChunk('VP8X', Buffer.from([0x02, 0, 0, 0, 3, 0, 0, 2, 0, 0])),
      riffChunk('ANIM', Buffer.alloc(6)),
      riffChunk('ANMF', Buffer.concat([Buffer.from([0, 0, 0, 0, 0, 0, 3, 0, 0, 2, 0, 0, 100, 0, 0, 0]), picture, extra])),
    ]);
    return riffChunk('RIFF', body);
  };
  const output = await stripImageMetadataLosslessly({ bytes: animated(riffChunk('XMP ', Buffer.from('Private note'))) });
  expect(Buffer.from(output)).toEqual(animated(Buffer.alloc(0)));
});

it('replaces a PNG colour profile name', async () => {
  const png = await image().withMetadata().png().toBuffer();
  const at = png.indexOf('iCCP') - 4;
  const data = png.subarray(at + 8, at + 8 + png.readUInt32BE(at));
  const named = Buffer.concat([Buffer.from('Private note'), data.subarray(data.indexOf(0))]);
  const chunk = Buffer.alloc(named.length + 12);
  chunk.writeUInt32BE(named.length);
  chunk.write('iCCP', 4);
  named.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  const input = Buffer.concat([png.subarray(0, at), chunk, png.subarray(at + 12 + data.length)]);
  const output = Buffer.from(await stripImageMetadataLosslessly({ bytes: input }));
  expect(output.includes('Private note')).toBe(false);
  expect((await sharp(output).metadata()).icc).toEqual((await sharp(png).metadata()).icc);
});

it('refuses extra bytes in a JFIF header and after a GIF looping instruction', async () => {
  const jpeg = await image().jpeg().toBuffer();
  const header = Buffer.concat([Buffer.from('JFIF\0'), Buffer.from([1, 1, 0, 0, 1, 0, 1, 0, 0]), Buffer.from('note')]);
  const segment = Buffer.concat([Buffer.from([0xff, 0xe0, 0, header.length + 2]), header]);
  const gif = await image().gif().toBuffer();
  // Signature and screen descriptor, then the global colour table.
  const at = 13 + 3 * (2 << (gif[10]! & 7));
  const loop = Buffer.concat([Buffer.from([0x21, 0xff, 11]), Buffer.from('NETSCAPE2.0'),
    Buffer.from([3, 1, 0, 0, 4]), Buffer.from('note'), Buffer.from([0])]);
  for (const bytes of [
    Buffer.concat([jpeg.subarray(0, 2), segment, jpeg.subarray(2)]),
    Buffer.concat([gif.subarray(0, at), loop, gif.subarray(at)]),
  ]) {
    await expect(stripImageMetadataLosslessly({ bytes })).rejects.toThrow('Invalid or unsupported image data');
  }
});

function pngChunk(type: string, data: Buffer): Buffer {
  const chunk = Buffer.alloc(data.length + 12);
  chunk.writeUInt32BE(data.length);
  chunk.write(type, 4);
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  return chunk;
}

function words(...values: number[]): Buffer {
  const data = Buffer.alloc(values.length * 4);
  values.forEach((value, index) => data.writeUInt32BE(value, index * 4));
  return data;
}

it('checks the image data of every animated PNG frame', async () => {
  const png = await image().png().toBuffer();
  const at = png.indexOf('IDAT') - 4;
  const idat = png.subarray(at + 8, at + 8 + png.readUInt32BE(at));
  // Sequence, width, height, offsets, then delay, dispose and blend.
  const control = (sequence: number) => pngChunk('fcTL', Buffer.concat([words(sequence, 4, 3, 0, 0), Buffer.from([0, 1, 0, 10, 0, 0])]));
  const animated = (second: Buffer) => Buffer.concat([
    png.subarray(0, 33), pngChunk('acTL', words(2, 0)), control(0), pngChunk('IDAT', idat),
    control(1), pngChunk('fdAT', Buffer.concat([words(2), second])), pngChunk('IEND', Buffer.alloc(0)),
  ]);
  const valid = animated(idat);
  expect(Buffer.from(await stripImageMetadataLosslessly({ bytes: valid }))).toEqual(valid);
  for (const second of [Buffer.from('not compressed'), Buffer.concat([idat, Buffer.from('note')])]) {
    await expect(stripImageMetadataLosslessly({ bytes: animated(second) })).rejects.toThrow('Invalid or unsupported image data');
  }
});
