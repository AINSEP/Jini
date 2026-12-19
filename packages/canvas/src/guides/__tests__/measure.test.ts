import { describe, expect, it } from 'vitest';
import { guideMeasurements, measurePoints, measurementLabel } from '../measure.js';

describe('guide measurements', () => {
  it('labels horizontal, vertical and diagonal distances compactly', () => {
    expect(measurementLabel({ dx: 120, dy: 0, distance: 120 })).toBe('120 px');
    expect(measurementLabel({ dx: 0, dy: -40, distance: 40 })).toBe('-40 px');
    expect(measurementLabel({ dx: 80, dy: -40, distance: Math.hypot(80, 40) })).toBe('80 × -40 px');
    expect(measurementLabel({ dx: Number.POSITIVE_INFINITY, dy: Number.POSITIVE_INFINITY, distance: 10 })).toBe('10 px');
  });

  it('measures points with a normalized angle', () => {
    expect(measurePoints({ from: { x: 10, y: 10 }, to: { x: 40, y: 50 } })).toEqual({
      dx: 30, dy: 40, distance: 50, angle: expect.closeTo(53.13, 2), label: '30 × 40 px',
    });
    expect(measurePoints({ from: { x: 0, y: 0 }, to: { x: 0, y: -10 } }).angle).toBe(270);
  });

  it('derives gap lines between neighbouring guides on each axis', () => {
    const lines = guideMeasurements({ ruler: 24, guides: [
      { id: 'a', axis: 'x', position: 220 }, { id: 'b', axis: 'x', position: 100 },
      { id: 'c', axis: 'y', position: 300 }, { id: 'd', axis: 'y', position: 300 },
      { id: 'e', axis: 'y', position: 120 },
    ] });
    expect(lines).toEqual([
      { id: 'gap-x-1', from: { x: 100, y: 40 }, to: { x: 220, y: 40 } },
      { id: 'gap-y-1', from: { x: 40, y: 120 }, to: { x: 40, y: 300 } },
    ]);
  });

  it('ignores guides without a finite position', () => {
    expect(guideMeasurements({ ruler: 0, guides: [
      { id: 'a', axis: 'x', position: Number.NaN }, { id: 'b', axis: 'x', position: 10 },
    ] })).toEqual([]);
  });
});
