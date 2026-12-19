import { ToolInputError } from '@jini-ai/core';
import { embeddedImage, keepEmbeddedCss } from './embedded-images.js';
import type { CaptureViewport } from './frame.js';
import type { BrowserCaptureGeometry } from './geometry.js';

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';
const XHTML_NAMESPACE = 'http://www.w3.org/1999/xhtml';
// The frame's sandbox and CSP do not travel with the exported file. SVG animation
// elements could rewrite a sanitized attribute after the document loads.
const BLOCKED_CLONE_CONTENT = 'script,link,meta,base,iframe,frame,object,embed,template,animate,animateMotion,animateTransform,animateColor,set,discard';
const RESOURCE_ATTRIBUTES: ReadonlySet<string> = new Set([
  'action', 'formaction', 'ping', 'srcset', 'imagesrcset', 'srcdoc',
  'data', 'manifest', 'archive', 'codebase', 'longdesc', 'lowsrc', 'dynsrc', 'attributionsrc',
]);
const REFERENCE_ATTRIBUTES: ReadonlySet<string> = new Set(['src', 'href', 'poster', 'background']);
const CSS_ATTRIBUTES: ReadonlySet<string> = new Set([
  'style', 'fill', 'stroke', 'clip-path', 'mask', 'mask-image', 'filter', 'cursor',
  'marker', 'marker-start', 'marker-mid', 'marker-end', 'color-profile', 'offset-path',
]);

export interface SerializeCaptureSvgInput {
  readonly doc: Document;
  readonly viewport: CaptureViewport;
  readonly geometry: BrowserCaptureGeometry;
}

function serialize(doc: Document, node: Node): string {
  const Serializer = doc.defaultView?.XMLSerializer;
  if (!Serializer) throw new ToolInputError({ message: 'This environment cannot serialize an SVG document.' });
  return new Serializer().serializeToString(node);
}

function keepReference(element: Element, name: string, value: string): boolean {
  if (name === 'href' && value.startsWith('#')) return true;
  if (!embeddedImage(value)) return false;
  if (name === 'href') return element.matches('image, feImage');
  if (name === 'src') return element.matches('img, input[type="image"]');
  return name === 'poster' || name === 'background';
}

// Let XMLSerializer declare namespaces from the DOM, including any retained XLink references.
export function stripCaptureAttribute(attr: Pick<Attr, 'name' | 'namespaceURI'>, name: string): boolean {
  return name.startsWith('on') || RESOURCE_ATTRIBUTES.has(name) || attr.name === 'xml:base'
    || attr.name === 'xmlns' || attr.name.startsWith('xmlns:') || (!attr.namespaceURI && name.includes(':'));
}

function sanitizeElement(element: Element): void {
  if (element.localName === 'style') element.textContent = keepEmbeddedCss(element.textContent ?? '');
  // Snapshot names before removal. A form control named "attributes" can shadow the live map.
  for (const qualifiedName of element.getAttributeNames()) {
    const attr = element.getAttributeNode(qualifiedName)!;
    const name = attr.localName.toLowerCase();
    if (stripCaptureAttribute(attr, name)) {
      element.removeAttributeNode(attr);
    } else if (REFERENCE_ATTRIBUTES.has(name)) {
      if (!keepReference(element, name, attr.value)) element.removeAttributeNode(attr);
    } else if (CSS_ATTRIBUTES.has(name)) {
      attr.value = keepEmbeddedCss(attr.value);
    }
  }
}

function captureContent(doc: Document): Element {
  const clone = doc.documentElement.cloneNode(true) as Element;
  for (const blocked of clone.querySelectorAll(BLOCKED_CLONE_CONTENT)) blocked.remove();
  sanitizeElement(clone);
  for (const element of clone.querySelectorAll('*')) sanitizeElement(element);
  return clone;
}

function captureRegion({ doc, viewport, geometry }: SerializeCaptureSvgInput): Element {
  const wrapper = doc.createElementNS(XHTML_NAMESPACE, 'div');
  wrapper.setAttribute('style', `position:relative;width:${geometry.width}px;height:${geometry.height}px;overflow:hidden`);
  const offset = doc.createElementNS(XHTML_NAMESPACE, 'div');
  offset.setAttribute('style', `position:absolute;left:${-geometry.x}px;top:${-geometry.y}px;width:${viewport.width}px`);
  offset.append(captureContent(doc));
  wrapper.append(offset);
  return wrapper;
}

/** Serialize a sanitized clone of the captured region as a standalone SVG with an XHTML `foreignObject`. */
export function serializeCaptureSvg({ doc, viewport, geometry }: SerializeCaptureSvgInput): Uint8Array {
  const svg = doc.createElementNS(SVG_NAMESPACE, 'svg');
  svg.setAttribute('width', String(geometry.width));
  svg.setAttribute('height', String(geometry.height));
  svg.setAttribute('viewBox', `0 0 ${geometry.width} ${geometry.height}`);
  const foreignObject = doc.createElementNS(SVG_NAMESPACE, 'foreignObject');
  foreignObject.setAttribute('x', '0');
  foreignObject.setAttribute('y', '0');
  foreignObject.setAttribute('width', String(geometry.width));
  foreignObject.setAttribute('height', String(geometry.height));
  foreignObject.append(captureRegion({ doc, viewport, geometry }));
  svg.append(foreignObject);
  return new TextEncoder().encode(`<?xml version="1.0" encoding="UTF-8"?>\n${serialize(doc, svg)}`);
}
