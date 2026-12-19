import { describe, expect, it } from 'vitest';
import { createGridaSnapPort, gridaSnapPort } from '../index.js';

describe('grida snap adapter', () => {
  it('aligns agent points to anchors and reports matched pairs', () => {
    const result = createGridaSnapPort().snap({ agents: [{ x: 98, y: 50 }], anchors: [{ x: 100, y: 200 }], threshold: 5 });
    expect(result.x).toBe(2);
    expect(result.y).toBe(0);
    expect(result.hits).toContainEqual({ axis: 'x', agent: 0, anchor: 0, delta: 2 });
    const both = createGridaSnapPort().snap({ agents: [{ x: 98, y: 198 }], anchors: [{ x: 100, y: 200 }], threshold: 5 });
    expect(both).toMatchObject({ x: 2, y: 2 });
    expect(both.hits.map(hit => hit.axis)).toEqual(['x', 'y']);
  });

  it('ignores snapping beyond the threshold or with a non-positive threshold', () => {
    expect(gridaSnapPort.snap({ agents: [{ x: 0, y: 0 }], anchors: [{ x: 50, y: 50 }], threshold: 5 }))
      .toEqual({ x: 0, y: 0, hits: [] });
    expect(gridaSnapPort.snap({ agents: [{ x: 0, y: 0 }], anchors: [{ x: 1, y: 1 }], threshold: 0 }))
      .toEqual({ x: 0, y: 0, hits: [] });
  });

  it('measures distance, direction and a compact label', () => {
    expect(gridaSnapPort.measure({ from: { x: 10, y: 10 }, to: { x: 40, y: 50 } }))
      .toMatchObject({ dx: 30, dy: 40, distance: 50, label: '30 × 40 px' });
    expect(gridaSnapPort.measure({ from: { x: 0, y: 0 }, to: { x: 0, y: -10 } }).angle).toBe(270);
  });
});
