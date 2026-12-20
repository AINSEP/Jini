import type { PDFPage } from 'pdf-lib';
import type { PdfSigningRect } from '../signing.js';

type Point = [number, number];
export function signingRect({ first, second }: { first: Point; second: Point }): PdfSigningRect | undefined {
  const clamp = (value: number) => Math.max(0, Math.min(1, value));
  const x = clamp(Math.min(first[0], second[0]));
  const y = clamp(Math.min(first[1], second[1]));
  const width = clamp(Math.max(first[0], second[0])) - x;
  const height = clamp(Math.max(first[1], second[1])) - y;
  if (width > 0 && height > 0) return { x, y, width, height };
}

export function pageGeometry(page: PDFPage) {
  const media = page.getMediaBox();
  const crop = page.getCropBox();
  const x = Math.max(media.x, crop.x);
  const y = Math.max(media.y, crop.y);
  const width = Math.min(media.x + media.width, crop.x + crop.width) - x;
  const height = Math.min(media.y + media.height, crop.y + crop.height) - y;
  const visible = width > 0 && height > 0 && width * height < media.width * media.height ? { x, y, width, height } : media;
  const angle = ((page.getRotation().angle % 360) + 360) % 360;
  const rotated = angle === 90 || angle === 270;
  const toPage = (u: number, v: number): Point => {
    switch (angle) {
      case 90: return [visible.x + v * visible.width, visible.y + u * visible.height];
      case 180: return [visible.x + (1 - u) * visible.width, visible.y + v * visible.height];
      case 270: return [visible.x + (1 - v) * visible.width, visible.y + (1 - u) * visible.height];
      default: return [visible.x + u * visible.width, visible.y + (1 - v) * visible.height];
    }
  };
  const toScreen = (px: number, py: number): Point => {
    const u = (px - visible.x) / visible.width;
    const v = (py - visible.y) / visible.height;
    switch (angle) {
      case 90: return [v, u];
      case 180: return [1 - u, v];
      case 270: return [1 - v, 1 - u];
      default: return [u, 1 - v];
    }
  };
  return { angle: rotated || angle === 180 ? angle : 0, toPage, toScreen,
    width: rotated ? visible.height : visible.width, height: rotated ? visible.width : visible.height };
}
