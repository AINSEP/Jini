import type { PdfSigningRect } from '@jini-ai/office/pdf';

export const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
export type FieldGesture = 'move' | 'resize';

export function fieldGeometry(rect: PdfSigningRect, mode: FieldGesture, dx: number, dy: number): PdfSigningRect {
  const { x, y, width, height } = rect;
  if (mode === 'resize') return { x, y, width: clamp(width + dx, 0.01, 1 - x), height: clamp(height + dy, 0.01, 1 - y) };
  return { x: clamp(x + dx, 0, 1 - width), y: clamp(y + dy, 0, 1 - height), width, height };
}

export function pdfPoint(page: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>, x: number, y: number) {
  if (!page.width || !page.height) return;
  return { x: (x - page.left) / page.width, y: (y - page.top) / page.height };
}

export function geometryChanged(before: PdfSigningRect, after: PdfSigningRect) {
  return Math.abs(before.x - after.x) + Math.abs(before.y - after.y)
    + Math.abs(before.width - after.width) + Math.abs(before.height - after.height) > 1e-9;
}
