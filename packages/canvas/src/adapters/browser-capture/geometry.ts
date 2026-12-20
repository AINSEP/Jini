import { ToolInputError } from '@jini-ai/core';
import { rejectInput } from '../../commands/input.js';
import type { PageScreenshotInput } from '@jini-ai/core/contracts/site/agentic-dom';
import type { CaptureViewport } from './frame.js';

interface CaptureRect extends CaptureViewport {
  readonly x: number;
  readonly y: number;
}

export interface BrowserCaptureGeometry extends CaptureRect {
  readonly scale: number;
  readonly truncated: boolean;
}

function handleBounds({ doc, handle, viewport }: { doc: Document; handle: string; viewport: CaptureViewport }): CaptureRect {
  const nodes = [...doc.querySelectorAll('[data-agent-element]')].filter(node => node.getAttribute('data-agent-element') === handle);
  if (nodes.length !== 1) throw new ToolInputError({ message: 'Capture needs one element with that published handle.' });
  const bounds = nodes[0]!.getBoundingClientRect();
  const x = Math.floor(Math.max(0, bounds.left));
  const y = Math.floor(Math.max(0, bounds.top));
  const width = Math.ceil(Math.min(viewport.width, bounds.right)) - x;
  const height = Math.ceil(Math.min(viewport.height, bounds.bottom)) - y;
  if (width <= 0 || height <= 0) throw new ToolInputError({ message: 'The published element is outside the capture viewport.' });
  return { x, y, width, height };
}

function documentBounds({ doc, viewport, request }: { doc: Document; viewport: CaptureViewport; request: PageScreenshotInput }): CaptureRect {
  if (request.handle !== undefined) return handleBounds({ doc, viewport, handle: request.handle });
  if (!request.fullPage) return { x: 0, y: 0, ...viewport };
  return {
    x: 0,
    y: 0,
    width: Math.max(viewport.width, doc.documentElement.scrollWidth, doc.body.scrollWidth),
    height: Math.max(viewport.height, doc.documentElement.scrollHeight, doc.body.scrollHeight),
  };
}

export function captureGeometry({ doc, viewport, request, scale, maxDimension, maxPixels }: {
  doc: Document;
  viewport: CaptureViewport;
  request: PageScreenshotInput;
  scale: number;
  maxDimension: number;
  maxPixels: number;
}): BrowserCaptureGeometry {
  const desired = documentBounds({ doc, viewport, request });
  const side = Math.floor(maxDimension / scale);
  const area = Math.floor(maxPixels / (scale * scale));
  const width = Math.min(desired.width, side, area);
  const height = Math.min(desired.height, side, Math.floor(area / width));
  if (height < 1) throw new ToolInputError({ message: 'Capture limits cannot fit a single pixel at this scale.' });
  return { ...desired, width, height, scale, truncated: width < desired.width || height < desired.height };
}

export function assertSnapshotBounds(rects: Iterable<DOMRect>, { width, height }: CaptureViewport): void {
  for (const rect of rects) {
    // Empty line boxes paint nothing. Fractional edge coordinates can differ by a layout unit.
    if (rect.width === 0 || rect.height === 0) continue;
    if (rect.left < -0.02 || rect.top < -0.02 || rect.right > width + 0.02 || rect.bottom > height + 0.02) {
      unsupportedClipping();
    }
  }
}

export function snapshotGeometry(doc: Document): CaptureViewport {
  const { innerWidth: width, innerHeight: height } = doc.defaultView!;
  const page = documentBounds({ doc, viewport: { width, height }, request: { fullPage: true } });
  if (page.width > width || page.height > height) {
    unsupportedClipping();
  }
  return { width, height };
}

function unsupportedClipping(): never {
  return rejectInput('canvas.export.unsupported', 'Cannot represent clipping in offline screen SVG. Use PNG.');
}

export function assertSnapshotElement(element: Element, style: CSSStyleDeclaration, viewport: CaptureViewport): void {
  assertSnapshotBounds(element.getClientRects(), viewport);
  // Chromium clips replaced images by default. Centered fill keeps all embedded pixels inside the box.
  if (element.localName === 'img') {
    const corners = [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomLeftRadius, style.borderBottomRightRadius];
    // A replaced element's rounded corners can clip pixels without changing its bounding box.
    if (style.objectFit !== 'fill' || style.objectPosition !== '50% 50%' || corners.some(radius => radius !== '0px')) {
      unsupportedClipping();
    }
    return;
  }
  // Scroll metrics omit negative overflow and cannot prove that a local clip is empty.
  if (style.overflowX !== 'visible' || style.overflowY !== 'visible') unsupportedClipping();
}
