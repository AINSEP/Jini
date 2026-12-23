import { loadEngine } from '../../base/optional-engine.js';
import { assertPngAnimation } from './apng.js';
import { malformed } from './exif.js';
import { stripGif } from './gif.js';
import { stripJpeg } from './jpeg.js';
import { stripPng } from './png.js';
import { stripWebp } from './webp.js';

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function isPng(bytes: Buffer): boolean {
  return bytes.subarray(0, 8).equals(PNG_SIGNATURE);
}

function stripContainer(bytes: Buffer): Buffer {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return stripJpeg(bytes);
  if (isPng(bytes)) return stripPng(bytes);
  if (/^GIF8[79]a$/.test(bytes.toString('latin1', 0, 6))) return stripGif(bytes);
  if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') return stripWebp(bytes);
  return malformed();
}

/** Remove image metadata without re-encoding JPEG, PNG, WebP or GIF.
 * @throws If the format is unsupported, its container is malformed, or the codec cannot decode it.
 */
export async function stripImageMetadataLosslessly({ bytes }: { bytes: Uint8Array }): Promise<Uint8Array> {
  // Snapshot before awaiting the decoder so the validated input and returned segments agree.
  const input = Buffer.from(bytes);
  const output = stripContainer(input);
  const { default: sharp } = await loadEngine(() => import('sharp'), 'sharp');
  // Container checks alone cannot detect damaged compressed pixels. Decode for validation only;
  // the caller gets the original picture data from the container copier.
  await sharp(input, { animated: true, failOn: 'warning', limitInputPixels: 32_000_000 }).raw().toBuffer();
  if (isPng(output)) await assertPngAnimation(output);
  return output;
}
