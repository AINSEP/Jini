import { ToolInputError } from '@jini-ai/core';
import { keepEmbeddedCss } from './embedded-images.js';
import type { CaptureViewport } from './frame.js';
import type { BrowserCaptureGeometry } from './geometry.js';

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';
const XHTML_NAMESPACE = 'http://www.w3.org/1999/xhtml';
// Head content that would fetch network resources or change the base URL when the SVG is rendered elsewhere.
const BLOCKED_CLONE_CONTENT = 'script,link,meta,base,iframe,frame,object,embed';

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

function offlineStyles(root: ParentNode): void {
  for (const style of root.querySelectorAll('style')) {
    style.textContent = keepEmbeddedCss(style.textContent ?? '');
  }
  for (const element of root.querySelectorAll('[style]')) {
    element.setAttribute('style', keepEmbeddedCss(element.getAttribute('style') ?? ''));
  }
}

function captureContent(doc: Document): Element {
  const clone = doc.documentElement.cloneNode(true) as Element;
  for (const blocked of clone.querySelectorAll(BLOCKED_CLONE_CONTENT)) blocked.remove();
  offlineStyles(clone);
  return clone;
}

function captureRegion({ doc, viewport, geometry }: SerializeCaptureSvgInput): Element {
  const wrapper = doc.createElementNS(XHTML_NAMESPACE, 'div');
  wrapper.setAttribute('xmlns', XHTML_NAMESPACE);
  wrapper.setAttribute('style', `position:relative;width:${geometry.width}px;height:${geometry.height}px;overflow:hidden`);
  const offset = doc.createElementNS(XHTML_NAMESPACE, 'div');
  offset.setAttribute('style', `position:absolute;left:${-geometry.x}px;top:${-geometry.y}px;width:${viewport.width}px`);
  offset.append(captureContent(doc));
  wrapper.append(offset);
  return wrapper;
}

/** Serialize the captured document region as a standalone SVG with an XHTML `foreignObject`.
 * Remote images and network CSS references are already stripped by the caller and the offline style pass. */
export function serializeCaptureSvg({ doc, viewport, geometry }: SerializeCaptureSvgInput): Uint8Array {
  const svg = doc.createElementNS(SVG_NAMESPACE, 'svg');
  svg.setAttribute('xmlns', SVG_NAMESPACE);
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
