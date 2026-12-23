import { OfficeError } from '../core/errors.js';

export const defaultSlideExportBytes = 64 * 1024 * 1024;

export function withinExportLimit(bytes: Uint8Array, format: string, limit = defaultSlideExportBytes) {
  if (bytes.byteLength > limit) {
    throw new OfficeError('invalid-data', `The ${format.toUpperCase()} export is ${bytes.byteLength} bytes. The limit is ${limit} bytes.`);
  }
  return bytes;
}

