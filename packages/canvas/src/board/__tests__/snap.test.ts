import { describe, expect, it, vi } from 'vitest';
import { createGridaSnap } from '../../adapters/grida-snap/index.js';
import { equalGap, projectGuideAnchors, snapAxis, type CanvasSnapPort } from '../index.js';

describe('board snap math', () => {
  const port = createGridaSnap();

  it('breaks fractional ties by input order and retains only hits for the chosen displacement', () => {
    const result = snapAxis(port, { axis: 'x', moving: [0.3, 1.3], targets: [0.1, 0.5, 1.1], zoom: 1 });
    expect(result.delta).toBeCloseTo(-0.2, 14);
    expect(result.hits).toEqual([
      { movingIndex: 0, targetIndex: 0 },
      { movingIndex: 1, targetIndex: 2 },
    ]);
  });

  it('projects guides only on their axis and within the frame, before board zoom', () => {
    const frame = { x: 10, y: 20, width: 200, height: 100, viewportWidth: 400 };
    const guides = [
      { id: 'vertical', axis: 'x', position: 100 },
      { id: 'horizontal', axis: 'y', position: 80 },
      { id: 'past-bottom', axis: 'y', position: 201 },
      { id: 'past-right', axis: 'x', position: 401 },
      { id: 'before-left', axis: 'x', position: -1 },
      { id: 'bottom', axis: 'y', position: 200 },
    ] as const;
    expect(projectGuideAnchors(frame, guides, 'x')).toEqual([60]);
    expect(projectGuideAnchors(frame, guides, 'y')).toEqual([60, 120]);
  });

  it.each([
    { movingIndex: -1, targetIndex: 0 },
    { movingIndex: 0, targetIndex: 1 },
    { movingIndex: 0.5, targetIndex: 0 },
    { movingIndex: 0, targetIndex: 0, delta: 1 },
  ])('rejects invalid or inconsistent adapter hits %o', ({ delta = 2, ...hit }) => {
    const broken: CanvasSnapPort = { ...port, snap: () => ({ delta, hits: [hit] }) };
    expect(() => snapAxis(broken, { axis: 'x', moving: [0], targets: [2], zoom: 1 })).toThrow(
      expect.objectContaining({
        code: 'canvas.port.invalid',
        message: 'CanvasSnapPort returned invalid snap hits. Details: canvas.port.invalid',
      }),
    );
  });

  it('converts five screen pixels to board units and keeps the threshold inclusive', () => {
    const snap = vi.spyOn(port, 'snap');
    const at = (target: number) => snapAxis(port, { axis: 'y', moving: [0], targets: [target], zoom: 2 });
    expect(at(2.4)).toEqual({ delta: 2.4, hits: [{ movingIndex: 0, targetIndex: 0 }] });
    expect(snap).toHaveBeenLastCalledWith({ axis: 'y', moving: [0], targets: [2.4], threshold: 2.5 });
    expect(at(2.5).delta).toBe(2.5);
    expect(at(2.6)).toEqual({ delta: 0, hits: [] });
    snap.mockRestore();
  });

  it('retains coincident anchors as hits even though the correction is zero', () => {
    expect(snapAxis(port, { axis: 'x', moving: [10], targets: [10, 12], zoom: 1 })).toEqual({
      delta: 0, hits: [{ movingIndex: 0, targetIndex: 0 }],
    });
  });

  it('rejects invalid zoom before asking the provider to snap', () => {
    const snap = vi.fn(port.snap);
    expect(() => snapAxis({ ...port, snap }, { axis: 'x', moving: [0], targets: [2], zoom: 0 })).toThrow(
      expect.objectContaining({ code: 'canvas.input.field', message: expect.stringContaining('Snap zoom') }),
    );
    expect(snap).not.toHaveBeenCalled();
  });

  it.each([
    { delta: Number.NaN, hits: [], field: 'delta' },
    { delta: 6, hits: [], field: 'delta' },
    { delta: 2, hits: [], field: 'hits' },
  ])('rejects invalid adapter corrections %o', ({ field, ...result }) => {
    const broken: CanvasSnapPort = { ...port, snap: () => result };
    expect(() => snapAxis(broken, { axis: 'x', moving: [0], targets: [2], zoom: 1 })).toThrow(
      expect.objectContaining({
        code: 'canvas.port.invalid',
        message: `CanvasSnapPort returned invalid snap ${field}. Details: canvas.port.invalid`,
      }),
    );
  });

  it('balances the gaps to neighboring edges without changing the moving width', () => {
    expect(equalGap({
      before: { start: 0, end: 10 },
      moving: { start: 13, end: 19 },
      after: { start: 26, end: 32 },
    })).toEqual({ delta: 2, gap: 5 });
    expect(equalGap({
      before: { start: 0, end: 10 },
      moving: { start: 9, end: 15 },
      after: { start: 26, end: 32 },
    })).toBeNull();
  });

  it('measures signed board offsets and the 3–4–5 distance', () => {
    expect(port.measure({ from: { x: 6, y: 2 }, to: { x: 3, y: 6 } })).toEqual({
      dx: -3, dy: 4, distance: 5,
    });
  });
});
