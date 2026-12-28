import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { convertImageForModels } from '../src/metadata/image.js';

const picture = (channels: 3 | 4) => sharp({ create: { width: 8, height: 6, channels, background: { r: 10, g: 20, b: 30, alpha: 0.5 } } }).avif().toBuffer();

describe('convertImageForModels', () => {
  it.each([
    ['an opaque', 3, '.jpg', 'jpeg'],
    ['a transparent', 4, '.png', 'png'],
  ] as const)('turns %s AVIF into a picture models accept', async (_label, channels, extension, format) => {
    const converted = await convertImageForModels({ bytes: await picture(channels) });
    expect(converted.extension).toBe(extension);
    expect(await sharp(converted.bytes).metadata()).toMatchObject({ format, width: 8, height: 6 });
  });

  it('rejects bytes that are not a picture', async () => {
    await expect(convertImageForModels({ bytes: new TextEncoder().encode('not a picture') })).rejects.toThrow();
  });
});
