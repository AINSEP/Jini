import type { SketchSvgExport } from '../../ports.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const XMLNS_NS = 'http://www.w3.org/2000/xmlns/';
const XLINK_NS = 'http://www.w3.org/1999/xlink';
const MIME = 'image/svg+xml';

// The drawing exporter uses this static vocabulary. Unknown elements and attributes fail closed.
const elements: ReadonlySet<string> = new Set([
  'svg', 'g', 'defs', 'metadata', 'style', 'title', 'desc', 'path', 'rect', 'circle', 'ellipse',
  'line', 'polyline', 'polygon', 'clipPath', 'mask', 'text', 'tspan', 'symbol', 'image', 'use',
]);
const plainAttributes: ReadonlySet<string> = new Set([
  'version', 'viewBox', 'width', 'height', 'x', 'y', 'x1', 'x2', 'y1', 'y2', 'cx', 'cy',
  'r', 'rx', 'ry', 'dx', 'dy', 'd', 'points', 'id', 'class', 'data-id', 'transform',
  'preserveAspectRatio', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit',
  'stroke-dasharray', 'stroke-dashoffset', 'opacity', 'stroke-opacity', 'fill-opacity', 'fill-rule',
  'clip-rule', 'clipPathUnits', 'maskUnits', 'maskContentUnits', 'text-anchor', 'direction',
  'dominant-baseline', 'font-family', 'font-size', 'font-weight',
]);
const fragment = /^#([\w-][\w.:-]*)$/u;
const localUrl = /^url\(#([\w-][\w.:-]*)\)$/u;
const referenceTargets: ReadonlyMap<string, string> = new Map([['clip-path', 'clipPath'], ['mask', 'mask']]);
const color = /^(?:#[\da-f]{3,8}|[a-z]+|(?:rgb|rgba|hsl|hsla)\([\d\s.,%+/-]+\))$/iu;
const rasterImage = /^data:image\/(?:png;base64,iVBORw0KGgo|jpeg;base64,\/9j\/|gif;base64,R0lGOD|webp;base64,UklGR)[\da-z+/]*={0,2}$/iu;

export class DrawingSvgError extends Error {
  constructor(readonly code: 'canvas.document.unsafe' | 'canvas.port.failed', message: string, options?: ErrorOptions) {
    super(`${message} Details: ${code}`, options);
  }
}

function unsafe(reason: string): never {
  throw new DrawingSvgError('canvas.document.unsafe', `Drawing SVG contains ${reason}.`);
}

function validateHref(element: Element, value: string, byId: ReadonlyMap<string, Element>): void {
  // Raster data is only allowed on images. Reuse elements can only address a symbol in this file.
  if (element.localName === 'image' && rasterImage.test(value)) return;
  const id = fragment.exec(value)?.[1];
  if (element.localName === 'use' && id && byId.get(id)?.localName === 'symbol') return;
  unsafe('an external or unsupported reference');
}

function validatePresentation(name: string, value: string, byId: ReadonlyMap<string, Element>): void {
  // Restrict CSS-bearing attributes to fixed grammar so escapes and nested URLs cannot bypass validation.
  if (name === 'style' && value === 'white-space: pre;') return;
  if (['fill', 'stroke'].includes(name) && color.test(value)) return;
  const target = referenceTargets.get(name);
  const id = localUrl.exec(value)?.[1];
  if (target && id && byId.get(id)?.localName === target) return;
  unsafe('unsupported styling or a non-local reference');
}

function validateAttribute(element: Element, attribute: Attr, byId: ReadonlyMap<string, Element>): void {
  const { localName: name, namespaceURI: ns, value } = attribute;
  // XML namespace declarations identify vocabularies and never provide a resource URL.
  if (ns === XMLNS_NS && [SVG_NS, XLINK_NS].includes(value)) return;
  if (name === 'href' && (ns === null || ns === XLINK_NS)) return validateHref(element, value, byId);
  // Excalidraw can emit a namespaced clip-path on framed drawings.
  if (ns && ns !== SVG_NS) unsafe('an unsupported attribute namespace');
  if (plainAttributes.has(name)) return;
  if (['clip-path', 'mask', 'fill', 'stroke', 'style'].includes(name)) {
    return validatePresentation(name, value, byId);
  }
  unsafe('an unsupported attribute');
}

function indexDrawingElements(root: Element): Map<string, Element> {
  const byId = new Map<string, Element>();
  for (const element of [root, ...root.querySelectorAll('*')]) {
    if (element.namespaceURI !== SVG_NS || !elements.has(element.localName)) unsafe('an unsupported element');
    // The pinned exporter emits an empty font stylesheet when font inlining is disabled.
    if (element.localName === 'style' && (element.children.length || element.textContent?.trim())) {
      unsafe('an embedded stylesheet');
    }
    const id = element.getAttribute('id');
    if (id === null) continue;
    if (byId.has(id)) unsafe('a duplicate element ID');
    byId.set(id, element);
  }
  return byId;
}

export function serializeDrawingSvg(svg: SVGSVGElement): SketchSvgExport {
  const xml = new XMLSerializer().serializeToString(svg);
  const parsed = new DOMParser().parseFromString(xml, MIME);
  const root = parsed.documentElement;
  // Validate the reparsed tree so the check covers exactly what the host will save.
  if (root.localName !== 'svg' || root.namespaceURI !== SVG_NS) unsafe('an invalid SVG root');
  const byId = indexDrawingElements(root);
  const walker = parsed.createTreeWalker(parsed, NodeFilter.SHOW_PROCESSING_INSTRUCTION | NodeFilter.SHOW_DOCUMENT_TYPE);
  if (walker.nextNode()) unsafe('an XML processing instruction or document type');
  for (const element of [root, ...root.querySelectorAll('*')]) {
    for (const attribute of element.attributes) validateAttribute(element, attribute, byId);
  }
  return { bytes: new TextEncoder().encode(xml), mime: MIME };
}
