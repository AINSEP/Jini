import type { CanvasGrid } from '../contracts.js';

/** Shared by the painted gradient and its snap targets, in screen CSS pixels. */
export function gridTracks(grid: CanvasGrid, span: number) {
  const margin = Math.max(0, Math.min(grid.margin, span / 2));
  const available = span - margin * 2;
  const gutter = Math.max(0, grid.gutter);
  const size = (available - gutter * (grid.count - 1)) / grid.count;
  if (!(available > 0) || !(size > 0)) return undefined;
  return { available, size, period: size + gutter, start: margin + (grid.offset ?? 0) };
}
