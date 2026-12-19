import { describe, expect, it, vi } from 'vitest';
import { createDesignCanvas, diffCheckpoint, booleanVector, type CanvasBoardItem, type CanvasPathOpsPort } from '../../index.js';
import { createPaperPathOps } from '../../adapters/paper/index.js';
import { designFixture } from '../../__tests__/design-fixture.js';

function vector(id: string, x: number, y: number, extra: Partial<CanvasBoardItem> = {}): CanvasBoardItem {
  return { id, kind: 'vector', x, y, width: 10, height: 10, path: { d: 'M0,0 h10 v10 h-10 z', fillRule: 'nonzero' }, ...extra };
}

async function seeded({ pathOps }: { pathOps?: CanvasPathOpsPort } = {}) {
  const fixture = designFixture();
  await fixture.store.commit({
    boardId: 'demo', principal: fixture.dependencies.principal, run: { id: 'seed' }, expectedRevision: 0,
    next: { ...fixture.seed, revision: 1, items: [vector('left', 0, 0, { fill: '#fff', stroke: '#000' }), vector('right', 5, 5)] },
  });
  const canvas = createDesignCanvas({ ...fixture.dependencies, ...(pathOps ? { pathOps } : {}) });
  return { ...fixture, canvas };
}

describe('vector board items', () => {
  it('creates a vector item with path, fill and stroke', async () => {
    const { call, store } = designFixture();
    await call('design.vector.create', {
      itemId: 'blob', d: 'M0,0 h10 v10 h-10 z', fillRule: 'evenodd', fill: '#fff', stroke: '#000',
      x: 10, y: 20, width: 30, height: 40, expectedRevision: 0,
    });
    const board = await store.read({ boardId: 'demo' });
    expect(board?.revision).toBe(1);
    expect(board?.items).toEqual([{
      id: 'blob', kind: 'vector', x: 10, y: 20, width: 30, height: 40,
      path: { d: 'M0,0 h10 v10 h-10 z', fillRule: 'evenodd' }, fill: '#fff', stroke: '#000',
    }]);
  });

  it('defaults the fill rule to nonzero and keeps the fields optional', async () => {
    const { call, store } = designFixture();
    await call('design.vector.create', { itemId: 'line', d: 'M0,0 L5,5', x: 0, y: 0, width: 5, height: 5, expectedRevision: 0 });
    const item = (await store.read({ boardId: 'demo' }))?.items[0];
    expect(item?.path).toEqual({ d: 'M0,0 L5,5', fillRule: 'nonzero' });
    expect(item).not.toHaveProperty('fill');
    expect(item).not.toHaveProperty('stroke');
  });

  it('rejects a taken identifier, unreadable path data, an unknown fill rule and out-of-range geometry', async () => {
    const { call } = designFixture();
    const base = { itemId: 'v', d: 'M0,0 h1 v1 z', x: 0, y: 0, width: 1, height: 1, expectedRevision: 0 };
    await expect(call('design.vector.create', { ...base, itemId: 'start' })).rejects.toThrow('An item with this identifier is already on the board.');
    await expect(call('design.vector.create', { ...base, d: '   ' })).rejects.toThrow(/CANVAS_VECTOR_PATH_INVALID/);
    await expect(call('design.vector.create', { ...base, d: 'not a path' })).rejects.toThrow(/CANVAS_VECTOR_PATH_INVALID/);
    await expect(call('design.vector.create', { ...base, d: 'L0,0' })).rejects.toThrow(/move command/);
    await expect(call('design.vector.create', { ...base, fillRule: 'winding' })).rejects.toThrow('Unsupported option for fillRule.');
    await expect(call('design.vector.create', { ...base, width: 0 })).rejects.toThrow('Value outside the allowed range for width.');
  });
});

describe('vector boolean operations', () => {
  it('replaces the operands with the result and records it in the turn checkpoint', async () => {
    const combine = vi.fn(createPaperPathOps().combine);
    const { call, store, canvas } = await seeded({ pathOps: { combine } });
    await call('design.vector.boolean', { itemIds: ['left', 'right'], operation: 'union', itemId: 'combined', expectedRevision: 1 }, canvas);
    const board = await store.read({ boardId: 'demo' });
    expect(board?.items).toEqual([{
      id: 'combined', kind: 'vector', x: 0, y: 0, width: 15, height: 15,
      path: { d: 'M0 0H10V5H15V15H5V10H0z', fillRule: 'nonzero' }, fill: '#fff', stroke: '#000',
    }]);
    expect(combine).toHaveBeenCalledWith(
      { operands: [{ d: 'M0 0H10V10H0z', fillRule: 'nonzero' }, { d: 'M5 5H15V15H5z', fillRule: 'nonzero' }], operation: 'union' },
      { signal: expect.anything() },
    );
    const checkpoint = (await store.checkpoints({ boardId: 'demo' })).at(-1);
    expect(diffCheckpoint(checkpoint!)).toEqual(expect.arrayContaining([
      { kind: 'item', id: 'left', change: 'removed' },
      { kind: 'item', id: 'right', change: 'removed' },
      { kind: 'item', id: 'combined', change: 'added' },
    ]));
  });

  it('lets the result reuse an operand identifier and inherit the first operand paint', async () => {
    const { call, store, canvas } = await seeded({ pathOps: createPaperPathOps() });
    await call('design.vector.boolean', { itemIds: ['left', 'right'], operation: 'intersect', itemId: 'left', expectedRevision: 1 }, canvas);
    const board = await store.read({ boardId: 'demo' });
    expect(board?.items).toMatchObject([{ id: 'left', x: 5, y: 5, width: 5, height: 5, path: { d: 'M5 0V5H0V0z' }, fill: '#fff', stroke: '#000' }]);
  });

  it('reports a missing host adapter with a specific error', async () => {
    const { call, canvas } = await seeded();
    await expect(call('design.vector.boolean', { itemIds: ['left', 'right'], operation: 'union', itemId: 'combined', expectedRevision: 1 }, canvas))
      .rejects.toThrow(/CANVAS_PATH_OPS_UNAVAILABLE/);
  });

  it('validates operands, identifiers and the result target before calling the adapter', async () => {
    const combine = vi.fn(async () => ({ d: 'M0,0' }));
    const { call, canvas, store } = await seeded({ pathOps: { combine } });
    const input = { itemIds: ['left', 'right'], operation: 'union', itemId: 'combined', expectedRevision: 1 };
    await expect(call('design.vector.boolean', { ...input, itemIds: 'left' }, canvas)).rejects.toThrow('Boolean operations need between 2 and 8 vector operands.');
    await expect(call('design.vector.boolean', { ...input, itemIds: ['left'] }, canvas)).rejects.toThrow('Boolean operations need between 2 and 8 vector operands.');
    await expect(call('design.vector.boolean', { ...input, itemIds: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'] }, canvas)).rejects.toThrow('Boolean operations need between 2 and 8 vector operands.');
    await expect(call('design.vector.boolean', { ...input, itemIds: ['left', 'left'] }, canvas)).rejects.toThrow('Each boolean operand ID must be unique.');
    await expect(call('design.vector.boolean', { ...input, itemIds: ['left', 1] }, canvas)).rejects.toThrow('Expected bounded text for operand.');
    await expect(call('design.vector.boolean', { ...input, itemIds: ['left', 'start'] }, canvas)).rejects.toThrow(/CANVAS_VECTOR_OPERAND_INVALID/);
    await expect(call('design.vector.boolean', { ...input, itemId: 'start' }, canvas)).rejects.toThrow('An item with this identifier is already on the board.');
    await expect(call('design.vector.boolean', { ...input, expectedRevision: 0 }, canvas)).rejects.toThrow('The design board changed. Read its current revision before trying again.');
    expect(combine).not.toHaveBeenCalled();
    expect((await store.read({ boardId: 'demo' }))?.revision).toBe(1);
  });

  it('rejects operands that are missing, not vectors, or have no path', async () => {
    const { seed } = designFixture();
    const board = { ...seed, items: [
      vector('left', 0, 0),
      { id: 'pic', kind: 'image' as const, x: 0, y: 0, width: 1, height: 1 },
      { id: 'bare', kind: 'vector' as const, x: 0, y: 0, width: 1, height: 1 },
    ] };
    const pathOps = { combine: async () => ({ d: 'M0,0' }) };
    for (const operand of ['missing', 'pic', 'bare']) {
      await expect(booleanVector({
        board, input: { itemIds: ['left', operand], operation: 'union', itemId: 'combined' }, pathOps,
      })).rejects.toThrow(/CANVAS_VECTOR_OPERAND_INVALID/);
    }
  });

  it('runs without a signal when the port is invoked directly and honours item scale', async () => {
    const { seed } = designFixture();
    const board = { ...seed, items: [vector('left', 0, 0), vector('right', 5, 5, { scale: 2 }), vector('other', 20, 20)] };
    const next = await booleanVector({
      board, input: { itemIds: ['left', 'right'], operation: 'exclude', itemId: 'combined' },
      pathOps: createPaperPathOps(),
    });
    expect(next.items).toMatchObject([{ id: 'combined', kind: 'vector', x: 0, y: 0, width: 25, height: 25 }, { id: 'other' }]);
  });

  it('measures the curve extrema instead of the control points or item frame', async () => {
    const { seed } = designFixture();
    const board = { ...seed, items: [
      vector('arch', 10, 0, { width: 20, height: 20, path: { d: 'M0 20C0 0 20 0 20 20Z' } }),
      vector('inside', 15, 10, { scale: 0.1 }),
    ] };
    const next = await booleanVector({
      board, input: { itemIds: ['arch', 'inside'], operation: 'union', itemId: 'result' },
      pathOps: createPaperPathOps(),
    });
    expect(next.items).toMatchObject([{ x: 10, y: 5, width: 20, height: 15, path: { d: 'M0 15C0 -5 20 -5 20 15z' } }]);
  });

  it('rejects malformed local paths and empty adapter results', async () => {
    const { seed } = designFixture();
    const input = { itemIds: ['a', 'b'], operation: 'intersect', itemId: 'result' };
    const board = { ...seed, items: [vector('a', 0, 0), vector('b', 20, 20)] };
    const malformed = { ...board, items: [vector('a', 0, 0, { path: { d: 'M0 0L' } }), vector('b', 20, 20)] };
    await expect(booleanVector({ board: malformed, input, pathOps: createPaperPathOps() }))
      .rejects.toThrow(/CANVAS_VECTOR_PATH_INVALID/);
    await expect(booleanVector({ board, input, pathOps: { combine: async () => ({ d: '' }) } }))
      .rejects.toThrow(/CANVAS_VECTOR_EMPTY_RESULT/);
  });

  it('preserves the gap between disjoint paths and rejects their empty intersection', async () => {
    const { seed } = designFixture();
    const board = { ...seed, items: [vector('a', -12, 7), vector('b', 18, 9)] };
    const input = { itemIds: ['a', 'b'], operation: 'union', itemId: 'both' };
    const pathOps = createPaperPathOps();
    const next = await booleanVector({ board, input, pathOps });
    expect(next.items).toMatchObject([{
      x: -12, y: 7, width: 40, height: 12, path: { d: 'M0 0H10V10H0zM30 2H40V12H30z' },
    }]);
    await expect(booleanVector({ board, input: { ...input, operation: 'intersect' }, pathOps }))
      .rejects.toThrow(/CANVAS_VECTOR_EMPTY_RESULT/);
  });

  it('rebases the remaining strip after subtracting a scaled operand', async () => {
    const { seed } = designFixture();
    const board = { ...seed, items: [vector('a', 20, 30), vector('b', 5, 25, { scale: 2 })] };
    const next = await booleanVector({
      board, input: { itemIds: ['a', 'b'], operation: 'subtract', itemId: 'strip' },
      pathOps: createPaperPathOps(),
    });
    expect(next.items).toMatchObject([{ x: 25, y: 30, width: 5, height: 10, path: { d: 'M0 0H5V10H0z' } }]);
  });
});
