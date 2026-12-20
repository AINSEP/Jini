import { loadEngine } from '../../base/optional-engine.js';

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
