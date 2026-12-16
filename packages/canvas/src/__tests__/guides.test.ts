import { describe, expect, it } from 'vitest';
import { designFixture } from './design-fixture.js';

describe('grid and guide commands', () => {
  it('stores validated layout grids and ruler guides without touching frame geometry', async () => {
    const { call, store } = designFixture();
    await call('design.screen.setGrid', { screenId: 'start', expectedRevision: 0, grids: [
      { id: 'columns', kind: 'columns', count: 4, gutter: 16, margin: 24, color: '#2563eb80' },
      { id: 'rows', kind: 'rows', count: 6, gutter: 8, margin: 12, offset: -4, visible: false },
    ] });
    await call('design.screen.setGuides', { screenId: 'start', expectedRevision: 1, guides: [
      { id: 'left', axis: 'x', position: 120 },
      { id: 'baseline', axis: 'y', position: 48, color: '#e5484d' },
    ] });
    const board = await store.read({ boardId: 'demo' });
    expect(board?.screens[0]).toMatchObject({
      viewportWidth: 800, width: 800, height: 600,
      grids: [
        { id: 'columns', kind: 'columns', count: 4, gutter: 16, margin: 24, color: '#2563eb80' },
        { id: 'rows', kind: 'rows', count: 6, gutter: 8, margin: 12, offset: -4, visible: false },
      ],
      guides: [{ id: 'left', axis: 'x', position: 120 }, { id: 'baseline', axis: 'y', position: 48, color: '#e5484d' }],
    });
    expect(board?.screens[1]?.grids).toBeUndefined();
    expect(board?.screens[1]?.guides).toBeUndefined();
  });

  it('clears grids and guides with empty lists', async () => {
    const { call, store } = designFixture();
    await call('design.screen.setGrid', { screenId: 'start', expectedRevision: 0, grids: [
      { id: 'columns', kind: 'columns', count: 2, gutter: 8, margin: 8 },
    ] });
    await call('design.screen.setGuides', { screenId: 'start', expectedRevision: 1, guides: [
      { id: 'left', axis: 'x', position: 10 },
    ] });
    await call('design.screen.setGrid', { screenId: 'start', expectedRevision: 2, grids: [] });
    await call('design.screen.setGuides', { screenId: 'start', expectedRevision: 3, guides: [] });
    const screen = (await store.read({ boardId: 'demo' }))?.screens[0];
    expect(screen?.grids).toEqual([]);
    expect(screen?.guides).toEqual([]);
  });

  it('rejects invalid grids and guides with specific details', async () => {
    const { call } = designFixture();
    await expect(call('design.screen.setGrid', { screenId: 'start', expectedRevision: 0, grids: [
      { id: 'a', kind: 'spiral', count: 2, gutter: 4, margin: 4 },
    ] })).rejects.toThrow('Unsupported layout grid kind. Details: grids[0].kind must be columns, rows or grid.');
    await expect(call('design.screen.setGrid', { screenId: 'start', expectedRevision: 0, grids: [
      { id: 'dup', kind: 'columns', count: 2, gutter: 4, margin: 4 },
      { id: 'dup', kind: 'rows', count: 2, gutter: 4, margin: 4 },
    ] })).rejects.toThrow('Duplicate layout grid identifier.');
    await expect(call('design.screen.setGrid', { screenId: 'start', expectedRevision: 0, grids: [
      { id: 'a', kind: 'columns', count: 2, gutter: 4, margin: 4, color: 'red' },
    ] })).rejects.toThrow('Expected a hexadecimal color.');
    await expect(call('design.screen.setGrid', { screenId: 'start', expectedRevision: 0, grids: [
      { id: 'a', kind: 'columns', count: 2.5, gutter: 4, margin: 4 },
    ] })).rejects.toThrow('Value outside the allowed range. Details: grids[0].count must be an integer between 1 and 64.');
    await expect(call('design.screen.setGrid', { screenId: 'start', expectedRevision: 0, grids: [
      { id: 'a', kind: 'columns', count: 1, gutter: 0, margin: 0, extra: true },
    ] })).rejects.toThrow('Unexpected layout grid field. Details: grids[0].extra is not supported');
    await expect(call('design.screen.setGrid', { screenId: 'start', expectedRevision: 0, grids: {} }))
      .rejects.toThrow('Expected a list of layout grids.');
    await expect(call('design.screen.setGrid', { screenId: 'start', expectedRevision: 0, grids: Array.from({ length: 9 }, (_, index) => (
      { id: `g${index}`, kind: 'columns', count: 1, gutter: 0, margin: 0 }
    )) })).rejects.toThrow('Too many layout grids.');
    for (const id of ['', 'a'.repeat(301), 'a\u0001', 'a\u007f', 5]) {
      await expect(call('design.screen.setGrid', { screenId: 'start', expectedRevision: 0, grids: [
        { id, kind: 'columns', count: 1, gutter: 0, margin: 0 },
      ] })).rejects.toThrow('Expected a stable identifier.');
    }
    await expect(call('design.screen.setGrid', { screenId: 'start', expectedRevision: 0, grids: [
      { id: 'a', kind: 'columns', count: '2', gutter: 0, margin: 0 },
    ] })).rejects.toThrow('Expected a finite number.');
    await expect(call('design.screen.setGrid', { screenId: 'start', expectedRevision: 0, grids: [
      { id: 'a', kind: 'columns', count: 1, gutter: 0, margin: 0, visible: 'yes' },
    ] })).rejects.toThrow('Expected a boolean grid visibility.');
    await expect(call('design.screen.setGuides', { screenId: 'missing', expectedRevision: 0, guides: [] }))
      .rejects.toThrow('The screen is not on the current board.');
    await expect(call('design.screen.setGuides', { screenId: 'start', expectedRevision: 0, guides: [
      { id: 'a', axis: 'z', position: 1 },
    ] })).rejects.toThrow('Unsupported guide axis. Details: guides[0].axis must be x or y.');
    await expect(call('design.screen.setGuides', { screenId: 'start', expectedRevision: 0, guides: [
      { id: 'a', axis: 'x', position: Number.POSITIVE_INFINITY },
    ] })).rejects.toThrow('Expected a finite number.');
  });
});
