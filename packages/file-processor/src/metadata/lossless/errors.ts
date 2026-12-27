export class ImageMetadataScrubError extends Error {
  constructor(readonly code: 'invalid-image' | 'leftover-metadata' | 'size-limit', options?: ErrorOptions) {
    super({
      'invalid-image': 'Invalid or unsupported image data',
      'leftover-metadata': 'Image metadata remains after scrubbing',
      'size-limit': 'Image exceeds the metadata scrub size limit',
    }[code], options);
    this.name = 'ImageMetadataScrubError';
  }
}

export function malformed(): never {
  throw new ImageMetadataScrubError('invalid-image');
}
