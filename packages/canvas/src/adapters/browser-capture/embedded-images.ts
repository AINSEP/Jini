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

const PNG_SIGNATURE = '\x89PNG\r\n\x1a\n';
const JPEG_SIGNATURE = '\xff\xd8\xff';
const maxImageBase64Length = 1_400_000;

function invalidSnapshotImage(): never {
  return rejectInput('canvas.export.unsupported', 'Cannot represent an image without bounded embedded PNG or JPEG data in offline screen SVG. Use PNG.');
}

function signedImage(data: string, mime: string): boolean {
  // Decode only enough bytes for the signature. Chromium must also have decoded the complete image.
  const signature = mime === 'png' ? PNG_SIGNATURE : JPEG_SIGNATURE;
  return atob(data.slice(0, 12)).startsWith(signature);
}

export function snapshotImageSource(image: HTMLImageElement): string {
  const src = image.getAttribute('src') ?? '';
  const match = /^data:image\/(png|jpeg);base64,([a-z0-9+/]+={0,2})$/iu.exec(src);
  const data = match?.[2];
  // Responsive sources can select a different image than the bounded src being serialized.
  if (!data || data.length > maxImageBase64Length || data.length % 4 !== 0 || image.currentSrc !== src) {
    return invalidSnapshotImage();
  }
  if (!signedImage(data, match![1]!.toLowerCase()) || !image.complete || !image.naturalWidth
      || image.naturalWidth * image.naturalHeight > 16_000_000) return invalidSnapshotImage();
  return src;
}
