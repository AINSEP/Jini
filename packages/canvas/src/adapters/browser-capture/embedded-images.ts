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

/** Strip network fetches from authored CSS so captured markup stays offline once it leaves the sandboxed frame. */
export function keepEmbeddedCss(css: string): string {
  const withoutImports = css.replace(/@import[^;]*(?:;|$)/giu, '');
  return withoutImports.replace(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\)/giu,
    (match, double: string | undefined, single: string | undefined, bare: string | undefined) =>
      embeddedImage(double ?? single ?? bare ?? '') ? match : 'none');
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
