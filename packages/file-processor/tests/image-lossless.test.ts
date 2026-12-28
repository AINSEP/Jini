import { crc32, deflateSync } from 'node:zlib';
import sharp from 'sharp';
import { expect, it } from 'vitest';
import { assertScrubbedContainer } from '../src/metadata/lossless/image.js';
import {
  CAPTURE_EXIF_TAGS,
  findImageMetadataLeftovers,
  ImageMetadataScrubError,
  type LosslessImageMetadataOptions,
  stripImageMetadataLosslessly,
} from '../src/metadata/image.js';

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
  const animated = (extra: Buffer, frameFlags = 0) => {
    const body = Buffer.concat([
      Buffer.from('WEBP'),
      riffChunk('VP8X', Buffer.from([0x02, 0, 0, 0, 3, 0, 0, 2, 0, 0])),
      riffChunk('ANIM', Buffer.alloc(6)),
      riffChunk('ANMF', Buffer.concat([Buffer.from([0, 0, 0, 0, 0, 0, 3, 0, 0, 2, 0, 0, 100, 0, 0, frameFlags]), picture, extra])),
    ]);
    return riffChunk('RIFF', body);
  };
  const output = await stripImageMetadataLosslessly({ bytes: animated(riffChunk('XMP ', Buffer.from('Private note'))) });
  expect(Buffer.from(output)).toEqual(animated(Buffer.alloc(0)));
  await expect(stripImageMetadataLosslessly({ bytes: animated(Buffer.alloc(0), 4) }))
    .rejects.toMatchObject({ code: 'invalid-image' });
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

// Fixed offsets make it possible to verify the compressed strip and zeroed gaps directly.
function tiffFixture(order: 'II' | 'MM', profile: Buffer, embedded = false) {
  const bytes = Buffer.alloc(512 + profile.length + 16);
  const short = (at: number, value: number) =>
    order === 'II' ? bytes.writeUInt16LE(value, at) : bytes.writeUInt16BE(value, at);
  const long = (at: number, value: number) =>
    order === 'II' ? bytes.writeUInt32LE(value, at) : bytes.writeUInt32BE(value, at);
  type Tag = [id: number, type: number, count: number, value: number];
  function directory(at: number, tags: Tag[], next = 0) {
    short(at, tags.length);
    tags.forEach(([id, type, count, value], i) => {
      const field = at + 2 + 12 * i;
      short(field, id);
      short(field + 2, type);
      long(field + 4, count);
      if (type === 3 && count === 1) short(field + 8, value);
      else long(field + 8, value);
    });
    long(at + 2 + 12 * tags.length, next);
  }
  const pixels = deflateSync(Buffer.from([110]));
  const imageTags: Tag[] = [[256, 3, 1, 1], [257, 3, 1, 1], [258, 3, 1, 8], [259, 3, 1, 8],
    [262, 3, 1, 1], [273, 4, 1, 470], [277, 3, 1, 1], [278, 4, 1, 1], [279, 4, 1, pixels.length]];
  const sharedTags: Tag[] = [[271, 2, 8, 420], [274, 3, 1, 6], [34665, 4, 1, 208]];
  if (embedded) sharedTags.push([282, 5, 1, 480]);
  if (profile.length) sharedTags.push([34675, 7, profile.length, 512]);
  const tags = [...(embedded ? [] : imageTags), ...sharedTags].sort(([a], [b]) => a - b);
  bytes.write(order);
  short(2, 42);
  long(4, 8);
  directory(8, tags, embedded ? 336 : 0);
  directory(208, [[36867, 2, 8, 430], [42036, 2, 8, 440]]);
  if (embedded) directory(336, [[315, 2, 8, 450]]);
  bytes.write('camera!\0', 420);
  bytes.write('allowed\0', 430);
  bytes.write('lens-id\0', 440);
  bytes.write('artist!\0', 450);
  bytes.write('padding', 460);
  long(480, 72);
  long(484, 1);
  if (!embedded) pixels.copy(bytes, 470);
  profile.copy(bytes, 512);
  bytes.write('trailer', 512 + profile.length);
  return { bytes, long, pixels };
}

it.each(['II', 'MM'] as const)('scrubs %s TIFF while preserving the original DEFLATE strip, orientation and ICC', async order => {
  const icc = (await sharp(await image().withMetadata().jpeg().toBuffer()).metadata()).icc!;
  const { bytes, pixels } = tiffFixture(order, icc);
  const result = Buffer.from(await stripImageMetadataLosslessly({ bytes }, { allowedExifTags: [36867] }));
  expect(result.subarray(470, 470 + pixels.length)).toEqual(pixels);
  expect(result.subarray(512)).toEqual(icc);
  expect((await sharp(result).metadata()).orientation).toBe(6);
  expect(result.subarray(430, 438)).toEqual(Buffer.from('allowed\0'));
  expect(result.subarray(440, 467)).toEqual(Buffer.alloc(27));
  expect(result.includes('camera!')).toBe(false);
  expect(await stripImageMetadataLosslessly({ bytes: result }, { allowedExifTags: [36867] })).toEqual(result);
});

it.each(['II', 'MM'] as const)('keeps expressly allowed fields in linked %s JPEG EXIF directories', async order => {
  const jpeg = await image().jpeg().toBuffer();
  const { bytes } = tiffFixture(order, Buffer.alloc(0), true);
  const exif = Buffer.concat([Buffer.from('Exif\0\0'), bytes]);
  const marker = Buffer.from([0xff, 0xe1, 0, 0]);
  marker.writeUInt16BE(exif.length + 2, 2);
  const input = Buffer.concat([jpeg.subarray(0, 2), marker, exif, jpeg.subarray(2)]);
  const output = Buffer.from(await stripImageMetadataLosslessly({ bytes: input }, { allowedExifTags: [282, 315, 36867] }));
  const metadata = await sharp(output).metadata();
  expect(metadata.orientation).toBe(6);
  expect(metadata.exif?.includes('allowed')).toBe(true);
  expect(metadata.exif?.includes('artist!')).toBe(true);
  // XResolution has rendering semantics in standalone TIFF and is opt-in here.
  expect(metadata.exif?.subarray(486, 494)).toEqual(bytes.subarray(480, 488));
  for (const text of ['camera!', 'lens-id', 'padding', 'trailer']) expect(metadata.exif?.includes(text)).toBe(false);
  expect(pictureBytes(output, 'jpeg')).toEqual(pictureBytes(jpeg, 'jpeg'));
});

it('removes directory links when every field they expose is removed', async () => {
  const jpeg = await image().jpeg().toBuffer();
  const { bytes } = tiffFixture('II', Buffer.alloc(0), true);
  const header = Buffer.from([0xff, 0xe1, 0, 0, 69, 120, 105, 102, 0, 0]);
  header.writeUInt16BE(bytes.length + 8, 2);
  const input = Buffer.concat([jpeg.subarray(0, 2), header, bytes, jpeg.subarray(2)]);
  const output = await stripImageMetadataLosslessly({ bytes: input });
  const exif = (await sharp(output).metadata()).exif!;
  // TIFF header, one orientation entry, and a zero next-directory pointer.
  expect(exif.subarray(6)).toEqual(Buffer.from([
    73, 73, 42, 0, 8, 0, 0, 0, 1, 0, 18, 1, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0,
  ]));
});

it('rebuilds PNG EXIF CRCs, removes private chunks and trims data after IEND', async () => {
  const png = await image().png().toBuffer();
  const { bytes } = tiffFixture('MM', Buffer.alloc(0), true);
  const input = Buffer.concat([png.subarray(0, 33), pngChunk('eXIf', bytes), pngChunk('vpAg', Buffer.from('private')), png.subarray(33)]);
  expect(() => assertScrubbedContainer(input, new Set([36867]))).toThrow(
    new ImageMetadataScrubError('leftover-metadata'),
  );
  const output = Buffer.from(await stripImageMetadataLosslessly({ bytes: input }, { allowedExifTags: [36867] }));
  const size = output.readUInt32BE(33);
  expect(output.toString('ascii', 37, 41)).toBe('eXIf');
  expect(output.subarray(41, 41 + size).includes('allowed')).toBe(true);
  expect(output.subarray(41, 41 + size).includes('camera!')).toBe(false);
  expect(output.readUInt32BE(41 + size)).toBe(crc32(output.subarray(37, 41 + size)));
  expect(output.subarray(45 + size)).toEqual(png.subarray(33));
  const extra = Buffer.concat([input, pngChunk('eXIf', bytes), Buffer.from('extra')]);
  expect(Buffer.from(await stripImageMetadataLosslessly({ bytes: extra }, { allowedExifTags: [36867] }))).toEqual(output);
  // A second EXIF block before the end of the picture goes too.
  const twice = Buffer.concat([input.subarray(0, -12), pngChunk('eXIf', bytes), input.subarray(-12)]);
  expect(Buffer.from(await stripImageMetadataLosslessly({ bytes: twice }, { allowedExifTags: [36867] }))).toEqual(output);
  expect(findImageMetadataLeftovers({ bytes: twice }, { allowedExifTags: [36867] }))
    .toContainEqual({ kind: 'block', name: 'second EXIF block' });
});

it('drops WebP metadata flags, GIF application data and trailing bytes while rejecting reserved flags', async () => {
  const still = await image().webp().toBuffer();
  const extended = (flags: number) => riffChunk('RIFF', Buffer.concat([
    Buffer.from('WEBP'), riffChunk('VP8X', Buffer.from([flags, 0, 0, 0, 3, 0, 0, 2, 0, 0])),
    still.subarray(12), ...(flags & 4 ? [riffChunk('XMP ', Buffer.from('note'))] : []),
  ]));
  expect(await stripImageMetadataLosslessly({ bytes: extended(12) })).toEqual(extended(0));
  await expect(stripImageMetadataLosslessly({ bytes: extended(0x80) })).rejects.toMatchObject({ code: 'invalid-image' });

  const gif = await image().gif().toBuffer();
  const app = Buffer.concat([Buffer.from([0x21, 0xff, 11]), Buffer.from('EXAMPLE1abc'), Buffer.from([2, 4, 5, 0])]);
  const input = Buffer.concat([gif.subarray(0, -1), app, gif.subarray(-1)]);
  expect(await stripImageMetadataLosslessly({ bytes: input })).toEqual(gif);
  expect(await stripImageMetadataLosslessly({ bytes: Buffer.concat([input, app]) })).toEqual(gif);
  expect(findImageMetadataLeftovers({ bytes: Buffer.concat([gif, app]) }))
    .toEqual([{ kind: 'trailing-bytes', length: app.length }]);
  expect(await stripImageMetadataLosslessly({ bytes: Buffer.concat([extended(0), app]) })).toEqual(extended(0));
  await expect(stripImageMetadataLosslessly({ bytes: still.subarray(0, -2) })).rejects.toMatchObject({ code: 'invalid-image' });
});

it('reports malformed directory cycles, lying lengths and truncated payloads with a scrub error', async () => {
  const cycle = tiffFixture('II', Buffer.alloc(0), true);
  cycle.long(208 + 2 + 2 * 12, 8);
  const length = tiffFixture('MM', Buffer.alloc(0), true);
  length.long(208 + 2 + 4, 0xffffffff);
  const png = await image().png().toBuffer();
  png.writeUInt32BE(0xffffffff, 33);
  for (const bytes of [cycle.bytes, length.bytes, png, tiffFixture('II', Buffer.alloc(0)).bytes.subarray(0, 475)]) {
    await expect(stripImageMetadataLosslessly({ bytes })).rejects.toMatchObject({ code: 'invalid-image' });
  }
  await expect(stripImageMetadataLosslessly({ bytes: new Uint8Array(256 * 1024 * 1024 + 1) }))
    .rejects.toMatchObject({ code: 'size-limit' });
});

function jpegProfilePart(index: number, count: number, bytes: Buffer): Buffer {
  const header = Buffer.from([0xff, 0xe2, 0, 0]);
  header.writeUInt16BE(bytes.length + 16, 2);
  return Buffer.concat([header, Buffer.from('ICC_PROFILE\0'), Buffer.from([index, count]), bytes]);
}

it('keeps split JPEG profiles intact and rejects incomplete, duplicate or oversized profile payloads', async () => {
  const jpeg = await image().jpeg().toBuffer();
  const icc = (await sharp(await image().withMetadata().jpeg().toBuffer()).metadata()).icc!;
  const first = jpegProfilePart(1, 2, icc.subarray(0, 128));
  const second = jpegProfilePart(2, 2, icc.subarray(128));
  const withProfile = (...parts: Buffer[]) => Buffer.concat([jpeg.subarray(0, 2), ...parts, jpeg.subarray(2)]);
  const complete = withProfile(second, first);
  expect(await stripImageMetadataLosslessly({ bytes: complete })).toEqual(complete);
  for (const bytes of [
    withProfile(first),
    withProfile(first, first, second),
    withProfile(jpegProfilePart(1, 1, Buffer.from('untyped bytes'))),
    withProfile(jpegProfilePart(1, 1, Buffer.concat([icc, Buffer.from('extra')]))),
  ]) {
    await expect(stripImageMetadataLosslessly({ bytes })).rejects.toMatchObject({ code: 'invalid-image' });
  }
});

it('verifies ICC payload size and compressed stream boundaries in TIFF, GIF and PNG', async () => {
  const icc = (await sharp(await image().withMetadata().jpeg().toBuffer()).metadata()).icc!;
  const gif = await image().gif().toBuffer();
  const png = await image().png().toBuffer();
  const tail = Buffer.from('extra');
  const withGifProfile = (profile: Buffer) => {
    const blocks = [];
    for (let at = 0; at < profile.length; at += 255) {
      const part = profile.subarray(at, at + 255);
      blocks.push(Buffer.from([part.length]), part);
    }
    return Buffer.concat([
      gif.subarray(0, -1), Buffer.from([0x21, 0xff, 11]), Buffer.from('ICCRGBG1012'),
      ...blocks, Buffer.from([0]), gif.subarray(-1),
    ]);
  };
  const withPngProfile = (compressed: Buffer) => Buffer.concat([
    png.subarray(0, 33), pngChunk('iCCP', Buffer.concat([Buffer.from('icc\0\0'), compressed])), png.subarray(33),
  ]);
  const validGif = withGifProfile(icc);
  const validPng = withPngProfile(deflateSync(icc));
  expect(await stripImageMetadataLosslessly({ bytes: validGif })).toEqual(validGif);
  expect(await stripImageMetadataLosslessly({ bytes: validPng })).toEqual(validPng);

  const paddedProfile = Buffer.concat([icc, tail]);
  const relabeledProfile = Buffer.from(paddedProfile);
  relabeledProfile.writeUInt32BE(relabeledProfile.length);
  for (const bytes of [
    tiffFixture('II', paddedProfile).bytes,
    withGifProfile(relabeledProfile),
    withPngProfile(Buffer.concat([deflateSync(icc), tail])),
  ]) {
    await expect(stripImageMetadataLosslessly({ bytes })).rejects.toMatchObject({ code: 'invalid-image' });
  }
});

it('checks WebP still-picture and animation layouts even when a decoder ignores extra picture data', async () => {
  const still = await image().webp().toBuffer();
  const picture = still.subarray(12);
  const webp = (...chunks: Buffer[]) => riffChunk('RIFF', Buffer.concat([Buffer.from('WEBP'), ...chunks]));
  const extended = (flags: number) => riffChunk('VP8X', Buffer.from([flags, 0, 0, 0, 3, 0, 0, 2, 0, 0]));
  const control = riffChunk('ANIM', Buffer.alloc(6));
  const frame = (x: number) => riffChunk('ANMF', Buffer.concat([
    Buffer.from([x, 0, 0, 0, 0, 0, 3, 0, 0, 2, 0, 0, 100, 0, 0, 0]), picture,
  ]));
  for (const bytes of [
    webp(picture, picture),
    webp(extended(0x02), control, picture),
    webp(extended(0x02), control, frame(1)),
    webp(extended(0x02), control, frame(0), picture),
    webp(extended(0x20), riffChunk('ICCP', Buffer.from('untyped bytes')), picture),
  ]) {
    await expect(stripImageMetadataLosslessly({ bytes })).rejects.toMatchObject({ code: 'invalid-image' });
  }

  const alpha = riffChunk('ALPH', Buffer.alloc(13, 0).fill(0x80, 1));
  const withAlpha = webp(extended(0x10), alpha, picture);
  expect(await stripImageMetadataLosslessly({ bytes: withAlpha })).toEqual(withAlpha);
  await expect(stripImageMetadataLosslessly({ bytes: webp(extended(0), alpha, picture) }))
    .rejects.toMatchObject({ code: 'invalid-image' });
});

it('keeps capture fields on request, trims a second EXIF block and reports what is left', async () => {
  const jpeg = await image().jpeg().toBuffer();
  const { bytes } = tiffFixture('II', Buffer.alloc(0), true);
  const header = Buffer.from([0xff, 0xe1, 0, 0, 69, 120, 105, 102, 0, 0]);
  header.writeUInt16BE(bytes.length + 8, 2);
  const block = Buffer.concat([header, bytes]);
  const input = Buffer.concat([jpeg.subarray(0, 2), block, block, jpeg.subarray(2), Buffer.from('extra')]);
  const options = { allowedExifTags: CAPTURE_EXIF_TAGS };
  const output = Buffer.from(await stripImageMetadataLosslessly({ bytes: input }, options));
  for (const text of ['camera!', 'allowed', 'lens-id']) expect(output.includes(text)).toBe(true);
  for (const text of ['artist!', 'extra']) expect(output.includes(text)).toBe(false);
  expect(output.indexOf('Exif')).toBe(output.lastIndexOf('Exif'));
  // Location fields are numbered 0 to 31.
  expect(CAPTURE_EXIF_TAGS.filter(tag => tag < 32)).toEqual([]);
  const left = findImageMetadataLeftovers({ bytes: input }, options);
  for (const item of [
    { kind: 'exif-field', tag: 315 },
    { kind: 'block', name: 'second EXIF block' },
    { kind: 'trailing-bytes', length: 5 },
  ]) expect(left).toContainEqual(item);
  expect(findImageMetadataLeftovers({ bytes: output }, options)).toEqual([]);
});

function exifSegment(data: Buffer): Buffer {
  const marker = Buffer.from([0xff, 0xe1, 0, 0]);
  marker.writeUInt16BE(data.length + 8, 2);
  return Buffer.concat([marker, Buffer.from('Exif\0\0'), data]);
}

// Interoperability and GPS directories number their fields alike.
function sharedNumbers() {
  const bytes = Buffer.alloc(200);
  const directory = (at: number, tags: [number, number, number, number][]) => {
    bytes.writeUInt16LE(tags.length, at);
    tags.forEach(([id, type, count, value], i) => {
      const field = at + 2 + 12 * i;
      bytes.writeUInt16LE(id, field);
      bytes.writeUInt16LE(type, field + 2);
      bytes.writeUInt32LE(count, field + 4);
      bytes.writeUInt32LE(value, field + 8);
    });
  };
  bytes.write('II');
  bytes.writeUInt16LE(42, 2);
  bytes.writeUInt32LE(8, 4);
  directory(8, [[34853, 4, 1, 80], [40965, 4, 1, 40]]);
  directory(40, [[1, 2, 8, 120]]);
  directory(80, [[1, 2, 8, 140]]);
  bytes.write('interop\0', 120);
  bytes.write('where!!\0', 140);
  return bytes;
}

it('retains a tag only in the directories that list it', async () => {
  const jpeg = await image().jpeg().toBuffer();
  const input = Buffer.concat([jpeg.subarray(0, 2), exifSegment(sharedNumbers()), jpeg.subarray(2)]);
  const strip = async (allowedExifTags: NonNullable<LosslessImageMetadataOptions['allowedExifTags']>) =>
    Buffer.from(await stripImageMetadataLosslessly({ bytes: input }, { allowedExifTags }));
  const interop = await strip({ interop: [1] });
  expect([interop.includes('interop'), interop.includes('where!!')]).toEqual([true, false]);
  expect(findImageMetadataLeftovers({ bytes: interop }, { allowedExifTags: { interop: [1] } })).toEqual([]);
  expect(findImageMetadataLeftovers({ bytes: input }, { allowedExifTags: { interop: [1] } }))
    .toContainEqual({ kind: 'block', name: 'location' });
  const gps = await strip({ gps: [1] });
  expect([gps.includes('interop'), gps.includes('where!!')]).toEqual([false, true]);
  const everywhere = await strip([1]);
  expect([everywhere.includes('interop'), everywhere.includes('where!!')]).toEqual([true, true]);
});

const personal = {
  IFD0: { Make: 'Camera-make', Artist: 'Owner-name' },
  IFD2: { BodySerialNumber: 'Serial-4711' },
  IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '51/1 30/1 0/1', GPSAreaInformation: 'Home-street' },
};

it.each(['jpeg', 'png', 'webp'] as const)('saves a %s whose first of two EXIF blocks is unreadable', async format => {
  const source = await image().withExif(personal).toFormat(format).toBuffer();
  const exif = (await sharp(source).metadata()).exif!;
  const block = exif.subarray(exif.toString('latin1', 0, 4) === 'Exif' ? 6 : 0);
  // Orientation 6 and a pointer past the end of the block.
  const broken = Buffer.from([73, 73, 42, 0, 8, 0, 0, 0, 2, 0, 18, 1, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0,
    105, 135, 4, 0, 1, 0, 0, 0, 255, 255, 0, 0, 0, 0, 0, 0]);
  const unreadable = [Buffer.concat([broken, Buffer.from('Owner-name')]), Buffer.from('Home-street, not TIFF')];
  for (const first of unreadable) {
    let input: Buffer;
    if (format === 'jpeg') {
      input = Buffer.concat([source.subarray(0, 2), exifSegment(first), source.subarray(2)]);
    } else if (format === 'png') {
      input = Buffer.concat([source.subarray(0, 33), pngChunk('eXIf', first), source.subarray(33)]);
    } else {
      // The extended header must stay first.
      input = Buffer.concat([source.subarray(0, 30), riffChunk('EXIF', first), source.subarray(30)]);
      input.writeUInt32LE(input.length - 8, 4);
    }
    const output = Buffer.from(await stripImageMetadataLosslessly({ bytes: input }, { allowedExifTags: CAPTURE_EXIF_TAGS }));
    for (const text of ['Owner-name', 'Serial-4711', 'Home-street']) expect(output.includes(text)).toBe(false);
    expect((await sharp(output).metadata()).orientation ?? 1).toBe(first === unreadable[0] ? 6 : 1);
    expect(findImageMetadataLeftovers({ bytes: output }, { allowedExifTags: CAPTURE_EXIF_TAGS })).toEqual([]);
    expect(findImageMetadataLeftovers({ bytes: input })).toContainEqual({ kind: 'block', name: 'unreadable EXIF block' });
  }
});

it('still refuses a file whose only EXIF block is unreadable', async () => {
  const jpeg = await image().jpeg().toBuffer();
  const input = Buffer.concat([jpeg.subarray(0, 2), exifSegment(Buffer.from('not TIFF')), jpeg.subarray(2)]);
  await expect(stripImageMetadataLosslessly({ bytes: input })).rejects.toMatchObject({ code: 'invalid-image' });
});

it('cleans pictures larger than 32 MiB and 32 megapixels', async () => {
  const jpeg = await image().jpeg().toBuffer();
  const padded = Buffer.concat([jpeg, Buffer.alloc(33 * 1024 * 1024)]);
  expect(Buffer.from(await stripImageMetadataLosslessly({ bytes: padded }))).toEqual(jpeg);
  const large = await sharp({ create: { width: 6000, height: 6000, channels: 3, background: '#126789' } }).png().toBuffer();
  expect((await stripImageMetadataLosslessly({ bytes: large })).byteLength).toBeGreaterThan(0);
}, 60_000);
