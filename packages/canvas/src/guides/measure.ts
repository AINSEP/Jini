import type { CanvasGuide } from '../contracts.js';
import type { CanvasMeasurement, CanvasMeasurementLine, CanvasPoint } from './ports.js';

const TENTH = 10;

function rounded(value: number): number {
  return Math.round(value * TENTH) / TENTH;
}

/** Keep one compact label for horizontal, vertical and diagonal measurements. */
export function measurementLabel({ dx, dy, distance }: Pick<CanvasMeasurement, 'dx' | 'dy' | 'distance'>): string {
  if (Math.abs(dy) < 0.5) return `${rounded(dx)} px`;
  if (Math.abs(dx) < 0.5) return `${rounded(dy)} px`;
  if (Number.isFinite(dx) && Number.isFinite(dy)) return `${rounded(dx)} × ${rounded(dy)} px`;
  return `${rounded(distance)} px`;
}

/** Vendor-free fallback used when a host has not supplied a snap port. */
export function measurePoints({ from, to }: { readonly from: CanvasPoint; readonly to: CanvasPoint }): CanvasMeasurement {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const distance = Math.hypot(dx, dy);
  const degrees = (Math.atan2(dy, dx) * 180) / Math.PI;
  const angle = ((degrees % 360) + 360) % 360;
  return { dx, dy, distance, angle, label: measurementLabel({ dx, dy, distance }) };
}

function adjacentPositions(guides: readonly CanvasGuide[], axis: CanvasGuide['axis']): readonly number[] {
  return guides.filter(guide => guide.axis === axis && Number.isFinite(guide.position))
    .map(guide => guide.position).sort((left, right) => left - right);
}

/**
 * Gap measurements between neighbouring guides on each axis, offset from the rulers so
 * labels stay visible above the screen content.
 */
export function guideMeasurements({ guides, ruler }: {
  readonly guides: readonly CanvasGuide[]; readonly ruler: number;
}): readonly CanvasMeasurementLine[] {
  const lines: CanvasMeasurementLine[] = [];
  for (const axis of ['x', 'y'] as const) {
    const positions = adjacentPositions(guides, axis);
    for (let index = 1; index < positions.length; index += 1) {
      const from = positions[index - 1]!;
      const to = positions[index]!;
      if (from === to) continue;
      lines.push(axis === 'x'
        ? { id: `gap-${axis}-${index}`, from: { x: from, y: ruler + 16 }, to: { x: to, y: ruler + 16 } }
        : { id: `gap-${axis}-${index}`, from: { x: ruler + 16, y: from }, to: { x: ruler + 16, y: to } });
    }
  }
  return lines;
}
