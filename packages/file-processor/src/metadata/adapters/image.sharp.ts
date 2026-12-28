import { loadEngine } from '../../base/optional-engine.js';
import { MAX_PIXELS } from '../lossless/limits.js';

const formats = ['jpeg', 'png', 'webp', 'gif'];

/** Re-encode supported raster formats without ancillary metadata, applying orientation to the pixels. */
export async function stripImageMetadata({ bytes }: { bytes: Uint8Array }, _optional = {}): Promise<Uint8Array> {
  const { default: sharp } = await loadEngine(() => import('sharp'), 'sharp');
  const image = sharp(bytes, { animated: true, limitInputPixels: 32_000_000 });
  const { format, orientation, pages = 1 } = await image.metadata();
  // Explicit formats avoid returning bytes in a different format from the original.
  if (!format || !formats.includes(format)) throw new Error('Expected JPEG, PNG, WebP or GIF');
  // Rotation of all pages is unsupported by the codec. Refuse ambiguous output.
  if (pages > 1 && orientation && orientation !== 1) throw new Error('Cannot orient an animated image');
  return image.autoOrient().toFormat(format).toBuffer();
}

/** Decode every frame and discard the pixels, so damaged compressed picture data is reported.
 * @throws If the codec is missing or cannot decode the image.
 */
export async function assertImageDecodes({ bytes }: { bytes: Uint8Array }, _optional = {}): Promise<void> {
  const { default: sharp } = await loadEngine(() => import('sharp'), 'sharp');
  await sharp(bytes, { animated: true, failOn: 'warning', limitInputPixels: MAX_PIXELS }).raw().toBuffer();
}

/** Decode a still picture (AVIF included) and re-encode it as JPEG, or PNG when it has transparency,
 * applying its orientation and dropping ancillary metadata. An animation keeps its first frame.
 * @throws If the codec is missing or cannot decode the picture.
 */
export async function convertImageForModels({ bytes }: { bytes: Uint8Array }, _optional = {}): Promise<{ bytes: Uint8Array; extension: '.jpg' | '.png' }> {
  const { default: sharp } = await loadEngine(() => import('sharp'), 'sharp');
  const image = sharp(bytes, { limitInputPixels: 32_000_000 }).autoOrient();
  const { hasAlpha } = await image.metadata();
  return hasAlpha
    ? { bytes: await image.png().toBuffer(), extension: '.png' }
    : { bytes: await image.jpeg({ quality: 90 }).toBuffer(), extension: '.jpg' };
}
