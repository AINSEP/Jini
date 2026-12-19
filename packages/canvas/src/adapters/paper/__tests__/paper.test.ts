// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { CanvasVectorPath } from '../../../contracts.js';
import { createPaperPathOps } from '../index.js';

function square(x: number, y: number, size: number): CanvasVectorPath {
  return { d: `M${x},${y} h${size} v${size} h-${size} z` };
}

describe('paper path operations', () => {
  it('proves boolean ops run headless in Node without jsdom', async () => {
    expect(typeof document).toBe('undefined');
    const united = await createPaperPathOps().combine({ operands: [square(0, 0, 10), square(5, 5, 10)], operation: 'union' });
    expect(united).toEqual({ d: 'M0,0h10v5h5v10h-10v-5h-5z', fillRule: 'nonzero' });
  });

  it.each([
    ['subtract', 'M0,0h10v5h-5v5h-5z'],
    ['intersect', 'M10,5v5h-5v-5z'],
    ['exclude', 'M0,0h10v5h-5v5h-5zM10,10v-5h5v10h-10v-5z'],
  ] as const)('folds %s left across the operands', async (operation, expected) => {
    const result = await createPaperPathOps().combine({ operands: [square(0, 0, 10), square(5, 5, 10)], operation });
    expect(result.d).toBe(expected);
  });

  it('keeps the evenodd rule and holes through a boolean op', async () => {
    const result = await createPaperPathOps().combine({
      operands: [{ d: 'M0,0 h20 v20 h-20 z M5,5 h10 v10 h-10 z', fillRule: 'evenodd' }], operation: 'union',
    });
    expect(result).toEqual({ d: 'M0,0h20v20h-20zM15,5h-10v10h10z', fillRule: 'evenodd' });
  });

  it('outlines a stroke into a filled region', async () => {
    const result = await createPaperPathOps().outlineStroke?.({ path: { d: 'M0,0 L100,0' }, width: 20 });
    expect(result).toEqual({ d: 'M0,-10h100v20h-100z', fillRule: 'nonzero' });
  });

  it('rejects unreadable path data, an empty result and a bad stroke width with specific text', async () => {
    const ops = createPaperPathOps();
    await expect(ops.combine({ operands: [{ d: 'nonsense' }], operation: 'union' }))
      .rejects.toThrow(/SVG path data could not be read\. Details: CANVAS_VECTOR_PATH_INVALID/);
    await expect(ops.combine({ operands: [{ d: 'z' }], operation: 'union' }))
      .rejects.toThrow(/SVG path data could not be read\. Details: CANVAS_VECTOR_PATH_INVALID/);
    await expect(ops.combine({ operands: [square(0, 0, 10), square(20, 20, 10)], operation: 'intersect' }))
      .rejects.toThrow(/empty path\. Details: CANVAS_VECTOR_EMPTY_RESULT/);
    await expect(ops.combine({ operands: [], operation: 'subtract' }))
      .rejects.toThrow(/at least one vector operand\. Details: CANVAS_VECTOR_OPERANDS_MISSING/);
    await expect(ops.outlineStroke?.({ path: square(0, 0, 10), width: 0 }))
      .rejects.toThrow(/positive number\. Details: CANVAS_VECTOR_STROKE_WIDTH/);
  });

  it('honours an aborted signal before doing any work', async () => {
    await expect(createPaperPathOps().combine(
      { operands: [square(0, 0, 10)], operation: 'union' }, { signal: AbortSignal.abort() },
    )).rejects.toThrow();
  });
});
