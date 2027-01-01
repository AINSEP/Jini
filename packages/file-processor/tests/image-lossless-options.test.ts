import sharp from 'sharp';
import { expect, it } from 'vitest';
import { findImageMetadataLeftovers, MalformedExifError, stripImageMetadataLosslessly } from '../src/metadata/image.js';

const jpeg = () => sharp({ create: { width: 2, height: 2, channels: 3, background: 'red' } }).jpeg().toBuffer();

it('uses the same inclusive input byte limit for inspection and scrubbing', async () => {
  const bytes = await jpeg();
  for (const maxBytes of [bytes.length - 1, -1, NaN, Infinity, 0.5]) {
    expect(() => findImageMetadataLeftovers({ bytes }, { maxBytes })).toThrow(/size limit/);
    await expect(stripImageMetadataLosslessly({ bytes }, { maxBytes })).rejects.toMatchObject({ code: 'size-limit' });
  }
  const options = { maxBytes: bytes.length };
  const clean = await stripImageMetadataLosslessly({ bytes }, options);
  expect(findImageMetadataLeftovers({ bytes: clean }, options)).toEqual([]);
});

it('identifies malformed embedded EXIF before returning a file to save', async () => {
  const source = await jpeg();
  const app1 = Buffer.from([255, 225, 0, 9, 69, 120, 105, 102, 0, 0, 1]);
  const bytes = Buffer.concat([source.subarray(0, 2), app1, source.subarray(2)]);
  expect(() => findImageMetadataLeftovers({ bytes })).toThrow(MalformedExifError);
  await expect(stripImageMetadataLosslessly({ bytes })).rejects.toMatchObject({
    name: 'MalformedExifError', reason: 'malformed-exif', code: 'invalid-image', cause: expect.any(Error),
  });
});
