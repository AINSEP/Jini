import { describe, expect, it } from 'vitest';
import { clampGridRect, freeGridRect, moveGridRect, type GridLimits } from './grid.js';

const limits: GridLimits = { columns: 10, minW: 2, maxW: 8, minH: 2, maxH: 6, maxY: 12 };
const rect = Object.freeze({ x: 2, y: 3, w: 4, h: 2 });

describe('grid geometry', () => {
  it('clamps dimensions before position on a narrow canvas and permits maxY of zero', () => {
    expect(clampGridRect({ rect, limits: { ...limits, columns: 2, maxY: 0 } }))
      .toEqual({ x: 0, y: 0, w: 2, h: 2 });
    expect(rect).toEqual({ x: 2, y: 3, w: 4, h: 2 });
  });

  it('clamps negative movement and shrinking dimensions', () => {
    expect(moveGridRect({ rect, limits, mode: 'move', dx: -5, dy: -5 }))
      .toEqual({ x: 0, y: 0, w: 4, h: 2 });
    expect(moveGridRect({ rect, limits, mode: 'resize', dx: -5, dy: -5 }))
      .toEqual({ x: 2, y: 3, w: 2, h: 2 });
  });

  it.each(['move', 'resize'] as const)('matches keyboard and rounded pointer steps in %s mode', mode => {
    const keyboard = moveGridRect({ rect, limits, mode, dx: 2, dy: -1 });
    const pointer = moveGridRect({ rect, limits, mode, dx: 31, dy: -30 }, { cell: { width: 20, height: 20 } });
    expect(pointer).toEqual(keyboard);
    expect(keyboard).toEqual(mode === 'move'
      ? { x: 4, y: 2, w: 4, h: 2 }
      : { x: 2, y: 3, w: 6, h: 2 });
  });

  it('lets rectangles touch on either axis', () => {
    const others = [{ x: 6, y: 3, w: 3, h: 4 }, { x: 2, y: 0, w: 4, h: 3 }];
    expect(freeGridRect({ rect, others, limits })).toEqual(rect);
    expect(freeGridRect({ rect, others: [{ x: 0, y: 3, w: 2, h: 2 }], limits })).toEqual(rect);
  });

  it('slides from the clamped position past chained blockers and leaves inputs alone', () => {
    const start = Object.freeze({ ...rect, y: -8 });
    const first = Object.freeze({ x: 2, y: 1, w: 3, h: 2 });
    const second = Object.freeze({ x: 2, y: 4, w: 3, h: 2 });
    const others = Object.freeze([second, first]);
    expect(freeGridRect({ rect: start, others, limits: { ...limits, maxY: 6 } }))
      .toEqual({ x: 2, y: 6, w: 4, h: 2 });
    expect(freeGridRect({ rect: start, others, limits: { ...limits, maxY: 5 } })).toBeNull();
    expect(start.y).toBe(-8);
    expect(others).toEqual([{ x: 2, y: 4, w: 3, h: 2 }, { x: 2, y: 1, w: 3, h: 2 }]);
  });

  it.each([{ columns: 1 }, { maxW: 1 }, { maxH: 1 }, { maxY: -1 }, { columns: 1.5 }, { minH: 0 }, { maxY: NaN }])(
    'rejects incompatible or invalid limits (%o)',
    override => expect(() => clampGridRect({ rect, limits: { ...limits, ...override } })).toThrow(RangeError),
  );

  it('rejects fractional steps, nonfinite travel, invalid cells and overflowing movement', () => {
    const input = { rect, limits, mode: 'move', dx: 1, dy: 0 } as const;
    expect(() => moveGridRect({ ...input, dx: 0.5 })).toThrow(RangeError);
    expect(() => moveGridRect({ ...input, dy: 0.5 })).toThrow(RangeError);
    expect(() => moveGridRect({ ...input, dx: Infinity }, { cell: { width: 1, height: 1 } })).toThrow(RangeError);
    expect(() => moveGridRect(input, { cell: { width: 0, height: 1 } })).toThrow(RangeError);
    expect(() => moveGridRect(input, { cell: { width: Infinity, height: 1 } })).toThrow(RangeError);
    expect(() => moveGridRect({ ...input, dx: Number.MAX_SAFE_INTEGER })).toThrow(RangeError);
  });

  it('rejects an invalid travel mode from an untyped caller', () => {
    const mode = 'drag' as Parameters<typeof moveGridRect>[0]['mode'];
    expect(() => moveGridRect({ rect, limits, mode, dx: 0, dy: 0 })).toThrow(TypeError);
  });

  it.each([
    { ...rect, x: NaN }, { ...rect, h: 0 }, { ...rect, w: 0 }, { ...rect, x: -1 }, { ...rect, y: -1 },
    { ...rect, x: Number.MAX_SAFE_INTEGER }, { ...rect, y: Number.MAX_SAFE_INTEGER },
  ])('validates every blocker before searching for space (%o)', blocker => {
    expect(() => freeGridRect({ rect, others: [blocker], limits })).toThrow(RangeError);
  });
});
