export { stripImageMetadata } from './adapters/image.sharp.js';
export { ImageMetadataScrubError, type ImageMetadataLeftover } from './lossless/exif.js';
export {
  CAPTURE_EXIF_TAGS,
  findImageMetadataLeftovers,
  stripImageMetadataLosslessly,
  type LosslessImageMetadataOptions,
} from './lossless/image.js';
