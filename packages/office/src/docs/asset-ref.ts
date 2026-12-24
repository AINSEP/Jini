import { OfficeError } from '../core/errors.js';

export const maxDocumentImageBytes = 10 * 1024 * 1024;
export const imageTooLarge = 'The image is larger than {size} MB. Choose a smaller one.';
export const imageSizeVars = (limit: number) => ({ size: Number((limit / 1024 / 1024).toFixed(2)) });
export const wrongImageType = 'Choose a PNG, JPEG, GIF, or WebP image.';

function hasBytes(bytes: Uint8Array, magic: readonly number[], offset = 0) {
  return magic.every((byte, index) => bytes[index + offset] === byte);
}

function rasterType(bytes: Uint8Array) {
  if (hasBytes(bytes, [137, 80, 78, 71, 13, 10, 26, 10])) return 'png';
  if (hasBytes(bytes, [255, 216, 255])) return 'jpeg';
  if (hasBytes(bytes, [71, 73, 70, 56, 55, 97]) || hasBytes(bytes, [71, 73, 70, 56, 57, 97])) return 'gif';
  if (hasBytes(bytes, [82, 73, 70, 70]) && hasBytes(bytes, [87, 69, 66, 80], 8)) return 'webp';
  throw new OfficeError('bad-format', wrongImageType);
}

export function checkDocumentImageSize(size: number, limit = maxDocumentImageBytes) {
  if (size > limit) throw new OfficeError('invalid-data', imageTooLarge.replace('{size}', String(imageSizeVars(limit).size)));
}

export function checkDocumentImage(bytes: Uint8Array, limit?: number) {
  checkDocumentImageSize(bytes.byteLength, limit);
  return rasterType(bytes);
}

export function documentImageData(bytes: Uint8Array, limit?: number) {
  const type = checkDocumentImage(bytes, limit);
  // Encode in multiples of three so only the final chunk can add Base64 padding.
  const chunks: string[] = [];
  const size = 24 * 1024;
  for (let i = 0; i < bytes.length; i += size) chunks.push(btoa(String.fromCharCode(...bytes.subarray(i, i + size))));
  return 'data:image/' + type + ';base64,' + chunks.join('');
}

export function documentImageId(value: unknown): string | undefined {
  const match = typeof value === 'string' && /^library-image:([a-z\d][a-z\d_-]{0,99})$/iu.exec(value);
  return match ? match[1] : undefined;
}
