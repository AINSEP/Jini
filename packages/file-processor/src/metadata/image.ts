export { convertImageForModels, stripImageMetadata } from './adapters/image.sharp.js';
export { ImageMetadataScrubError } from './lossless/errors.js';
export type { ExifDirectory, ImageMetadataLeftover } from './lossless/exif.js';
export {
  CAPTURE_EXIF_TAGS,
  findImageMetadataLeftovers,
  stripImageMetadataLosslessly,
  type LosslessImageMetadataOptions,
} from './lossless/image.js';
