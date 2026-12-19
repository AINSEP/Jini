import { describe, expect, it } from 'vitest';
import { appendVectorItem } from '../commands/board.js';
import { diffCheckpoint, type CanvasVectorItem } from '../index.js';
import { designFixture } from './design-fixture.js';

const path = { d: 'M 0 0 L 10 0 L 10 10 L 0 10 Z M 2 2 L 8 2 L 8 8 L 2 8 Z',
  fillRule: 'evenodd', viewWidth: 10, viewHeight: 10 } as const;
const vector: CanvasVectorItem = {
  id: 'shape', kind: 'vector', x: 0, y: 0, width: 10, height: 10, path, fill: '#000000', stroke: 'none',
};

describe('vector item admission', () => {
  it.each([
    ['malformed command', 'M 0 0 L 5 Z'],
    ['unsupported command', 'M 0 0 H 5 Z'],
    ['non-finite coordinate', 'M 0 0 L 1e999 5 Z'],
    ['open curve', 'M 0 0 C 1 2 3 4 5 6'],
    ['open first contour', 'M 0 0 L 5 5 M 1 1 L 2 2 Z'],
    ['malformed separator', 'M 0 0 L 5 5, Z'],
  ])('rejects %s without changing the board', (_label, d) => {
    const { seed } = designFixture();
    expect(() => appendVectorItem({ board: seed, item: { ...vector, path: { ...path, d } } }))
      .toThrow(expect.objectContaining({ code: 'canvas.vector.path', message: expect.stringContaining('shape must contain a bounded closed M/L/C/Z path.') }));
    expect(seed.items).toEqual([]);
  });

  it.each(['fill', 'stroke'])('rejects remote %s', field => {
    const { seed } = designFixture();
    expect(() => appendVectorItem({ board: seed, item: { ...vector, [field]: 'url(https://example.com/paint)' } }))
      .toThrow(expect.objectContaining({ code: 'canvas.input.field', message: expect.stringContaining(field) }));
  });

  it('allows 512 segments and rejects 513, counting the closing segment', () => {
    const { seed } = designFixture();
    const itemWithLines = (count: number) => ({ ...vector, path: { ...path, d: `M 0 0${' L 1 1'.repeat(count)} Z` } });
    expect(appendVectorItem({ board: seed, item: itemWithLines(511) }).items).toEqual([itemWithLines(511)]);
    expect(() => appendVectorItem({ board: seed, item: itemWithLines(512) }))
      .toThrow(expect.objectContaining({ code: 'canvas.input.field', message: expect.stringContaining('512 segments') }));
  });

  it.each([
    [{ width: 0 }, 'width'],
    [{ path: { ...path, viewHeight: Infinity } }, 'viewHeight'],
    [{ path: { ...path, fillRule: 'alternate' } }, 'fillRule'],
    [{ path: { ...path, extra: true } }, 'extra'],
    [{ path: undefined }, 'path must be an object'],
  ])('rejects an invalid vector item (%j)', (patch, field) => {
    const { seed } = designFixture();
    expect(() => appendVectorItem({ board: seed, item: { ...vector, ...patch } }))
      .toThrow(expect.objectContaining({ code: 'canvas.input.field', message: expect.stringContaining(field) }));
  });

  it('keeps the exact compound path and the existing item identity used by checkpoints', () => {
    const { seed } = designFixture();
    const after = appendVectorItem({ board: seed, item: vector });
    expect(after.items).toEqual([vector]);
    expect(after.screens).toBe(seed.screens);
    expect(diffCheckpoint({ id: 'test', boardId: seed.id, principalId: 'owner', runId: 'test',
      status: 'completed', before: seed, after })).toEqual([{ id: vector.id, kind: 'item', change: 'added' }]);
  });

  it('rejects a result ID in any board namespace, including Trash', () => {
    const { seed } = designFixture();
    const screen = seed.screens[0]!;
    const board = { ...seed, items: [vector], drawing: [{ id: 'drawing', type: 'rectangle', x: 0, y: 0, version: 1 }],
      screenTrash: [{ id: 'removed', screen: { ...screen, id: 'removed' }, deletedAt: 0 }] };
    for (const id of ['shape', screen.id, 'drawing', 'removed']) {
      expect(() => appendVectorItem({ board, item: { ...vector, id } }))
        .toThrow(expect.objectContaining({ code: 'canvas.vector.id', message: expect.stringContaining(`Result ID ${id} is reserved.`) }));
    }
  });

  it('allows 250 vectors beside 250 marks and rejects the next vector', () => {
    const { seed } = designFixture();
    const marks = Array.from({ length: 250 }, (_, i) => ({
      id: `mark-${i}`, kind: 'note' as const, x: 0, y: 0, width: 10, height: 10,
    }));
    const vectors = Array.from({ length: 249 }, (_, i) => ({ ...vector, id: `vector-${i}` }));
    const full = appendVectorItem({ board: { ...seed, items: [...marks, ...vectors] }, item: vector });
    expect(full.items).toHaveLength(500);
    expect(() => appendVectorItem({ board: full, item: { ...vector, id: 'overflow' } }))
      .toThrow(expect.objectContaining({ code: 'canvas.input.field', message: expect.stringContaining('250 vectors') }));
  });
});
