import { readImageHeader } from '@jini-ai/core/primitives';
import { rejectInput } from '../../commands/input.js';

const IMAGE_ATTRS = ['src', 'href', 'xlink:href'] as const;
const IMAGE_STYLES = ['background-image', 'list-style-image', 'border-image-source', 'mask-image', 'content'] as const;

function embeddedImage(value: string): boolean {
  return /^data:image\//iu.test(value.trim());
}

export function keepEmbeddedImageSources(document: Document): void {
  // The clone's image loader may run in the app's JS realm, so iframe CSP alone is not its asset policy.
  for (const element of document.querySelectorAll('img,source,image,input[type="image"]')) {
    element.removeAttribute('srcset');
    for (const attr of IMAGE_ATTRS) removeRemoteImage(element, attr);
  }
}

function removeRemoteImage(element: Element, attr: string): void {
  const value = element.getAttribute(attr);
  if (value && !embeddedImage(value)) element.removeAttribute(attr);
}

function remoteImageStyle(value: string): boolean {
  const urls = value.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\)/giu);
  return [...urls].some((match) => !embeddedImage(match[1] ?? match[2] ?? match[3] ?? ''));
}

function keepEmbeddedStyles(window: Window, element: ElementCSSInlineStyle & Element): void {
  const computed = window.getComputedStyle(element);
  for (const property of IMAGE_STYLES) {
    // Computed values have resolved custom properties and normalized CSS escapes into url() tokens.
    if (remoteImageStyle(computed.getPropertyValue(property))) element.style.setProperty(property, 'none', 'important');
  }
}

export function keepEmbeddedCloneImages(document: Document): void {
  keepEmbeddedImageSources(document);
  const window = document.defaultView;
  if (!window) return;
  // The clone includes materialized pseudo-elements, whose image sources also need to stay offline.
  for (const element of document.querySelectorAll('*')) {
    if ('style' in element) keepEmbeddedStyles(window, element as ElementCSSInlineStyle & Element);
  }
}

const maxImageUrlLength = 1_400_000;

function invalidSnapshotImage(): never {
  return rejectInput('canvas.export.unsupported', 'Cannot represent an image without bounded embedded PNG or JPEG data in offline screen SVG. Use PNG.');
}

function validImageHeader(data: string, mime: string): boolean {
  // Reject malformed base64 before decoding and use encoded dimensions to catch density-adjusted images.
  if (data.length % 4 !== 0) return false;
  const header = readImageHeader({ body: Uint8Array.from(atob(data), byte => byte.charCodeAt(0)) });
  return header?.mimeType === `image/${mime}` && header.width * header.height <= 16_000_000;
}

// Let the browser decode the SVG in image mode. The download carries pixels only.
function snapshotSvgPixels(image: HTMLImageElement): string {
  const { naturalWidth: width, naturalHeight: height } = image;
  if (!image.complete || !width || !height || width * height > 16_000_000) return invalidSnapshotImage();
  const canvas = image.ownerDocument.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) return invalidSnapshotImage();
  context.drawImage(image, 0, 0);
  const png = canvas.toDataURL('image/png');
  if (!png.startsWith('data:image/png;base64,') || png.length > maxImageUrlLength) return invalidSnapshotImage();
  return png;
}

export function snapshotImageSource(image: HTMLImageElement): string {
  const src = image.getAttribute('src') ?? '';
  if (src.length <= maxImageUrlLength && image.currentSrc === src && /^data:image\/svg\+xml[;,]/iu.test(src)) {
    return snapshotSvgPixels(image);
  }
  return snapshotBitmap(image, src);
}

function snapshotBitmap(image: HTMLImageElement, src: string): string {
  const match = /^data:image\/(png|jpeg);base64,([a-z0-9+/]+={0,2})$/iu.exec(src);
  // Responsive sources can select a different image than the bounded src being serialized.
  if (!match || src.length > maxImageUrlLength || image.currentSrc !== src) {
    return invalidSnapshotImage();
  }
  // Require a decoded image as well as a valid binary header. A forged header alone cannot supply pixels.
  if (!validImageHeader(match[2]!, match[1]!.toLowerCase()) || !image.complete || !image.naturalWidth) {
    return invalidSnapshotImage();
  }
  return src;
}
