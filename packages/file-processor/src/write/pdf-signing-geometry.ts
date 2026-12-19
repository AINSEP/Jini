import type { PDFPage } from 'pdf-lib';
import type { PdfViewerBounds } from '../read/pdf-viewer.js';

type Point = [number, number];

function visibleBox(page: PDFPage) {
  const media = page.getMediaBox();
  const crop = page.getCropBox();
  const x = Math.max(media.x, crop.x);
  const y = Math.max(media.y, crop.y);
  const width = Math.min(media.x + media.width, crop.x + crop.width) - x;
  const height = Math.min(media.y + media.height, crop.y + crop.height) - y;
  // A crop box outside the media box cannot describe visible PDF geometry.
  return width > 0 && height > 0 ? { x, y, width, height } : media;
}

export function signingPageGeometry(page: PDFPage) {
  const visible = visibleBox(page);
  const angle = ((page.getRotation().angle % 360) + 360) % 360;
  const sideways = angle === 90 || angle === 270;
  function toPage(u: number, v: number): Point {
    const { x, y, width, height } = visible;
    switch (angle) {
      case 90: return [x + v * width, y + u * height];
      case 180: return [x + (1 - u) * width, y + v * height];
      case 270: return [x + (1 - v) * width, y + (1 - u) * height];
      default: return [x + u * width, y + (1 - v) * height];
    }
  }
  function toViewer(px: number, py: number): Point {
    const u = (px - visible.x) / visible.width;
    const v = (py - visible.y) / visible.height;
    switch (angle) {
      case 90: return [v, u];
      case 180: return [1 - u, v];
      case 270: return [1 - v, 1 - u];
      default: return [u, 1 - v];
    }
  }
  return { angle, toPage, toViewer,
    width: sideways ? visible.height : visible.width, height: sideways ? visible.width : visible.height };
}

export function signingViewerRect([ax, ay]: Point, [bx, by]: Point): PdfViewerBounds | undefined {
  const clamp = (value: number) => Math.max(0, Math.min(1, value));
  const x = clamp(Math.min(ax, bx));
  const y = clamp(Math.min(ay, by));
  const width = clamp(Math.max(ax, bx)) - x;
  const height = clamp(Math.max(ay, by)) - y;
  if (width > 0 && height > 0) return { x, y, width, height };
}
