import type { StoredAttachment } from '@jini-ai/core/contracts/site/daemon-http';
import { hasPngSignature, hasJpegSignature, hasGifSignature, hasWebpSignature, hasAvifSignature } from '@jini-ai/core/primitives';

/** Every recognized image signature, checked in this order until one matches. */
const IMAGE_SIGNATURE_MATCHERS: readonly ((args: { body: Uint8Array }) => boolean)[] = [
  hasPngSignature,
  hasJpegSignature,
  hasGifSignature,
  hasWebpSignature,
  hasAvifSignature,
];

/**
 * Infers `'image'` from the leading bytes rather than from a renderer-controlled MIME type or file
 * extension. PNG, JPEG, GIF87a/89a, WEBP, and AVIF (brand-checked ISO-BMFF, see
 * {@link hasAvifSignature}) are recognized; everything else is `'file'` — including a plain MP4 or
 * other non-AVIF ISO-BMFF file, which shares AVIF's `ftyp` tag but is deliberately NOT matched here
 * (a brand-blind `ftyp` check would classify video as an image).
 *
 * `kind` decides whether a path is later passed to `AgentExecutor.run()`'s `imagePaths`, so letting
 * a renderer assert it would let a renderer choose how the agent runtime parses the bytes.
 */
export function detectAttachmentKind({ body }: { readonly body: Uint8Array }, _optional: Record<string, never> = {}): StoredAttachment['kind'] {
  return IMAGE_SIGNATURE_MATCHERS.some((matchesSignature) => matchesSignature({ body })) ? 'image' : 'file';
}
