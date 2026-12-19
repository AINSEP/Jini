import { describe, expect, it, vi } from 'vitest';
import { createBoardSync } from '../board-sync.js';
import { projectBoard, reconcileBoard, screenPlacement } from '../index.js';
import { designFixture } from '../../__tests__/design-fixture.js';

describe('board synchronization', () => {
  it('adds and removes projections without resetting a local drag or echoing repeated input', () => {
    const { seed } = designFixture();
    const first = projectBoard({ board: seed });
    const local = [{ ...first[0]!, x: 40 }, first[1]!];
    expect(reconcileBoard({ previous: first, next: first, local })).toEqual(local);
    const next = projectBoard({ board: { ...seed, screens: [{ ...seed.screens[0]!, x: 60 }] } });
    const rebuilt = reconcileBoard({ previous: first, next, local });
    expect(rebuilt).toMatchObject([{ id: 'start', x: 60 }]);
    expect(reconcileBoard({ previous: next, next, local: rebuilt })).toBe(rebuilt);
  });

  it('projects vector items with their path and paints', () => {
    const { seed } = designFixture();
    const vector = { id: 'blob', kind: 'vector' as const, x: 10, y: 20, width: 30, height: 40,
      path: { d: 'M0,0 h1 v1 z', fillRule: 'evenodd' as const }, fill: '#fff', stroke: '#000' };
    const scene = projectBoard({ board: { ...seed, items: [vector] } });
    expect(scene.find(row => row.id === 'blob')).toEqual(vector);
  });

  it('projects move and resize through pan and zoom in CSS pixels', () => {
    const screen = { ...projectBoard({ board: designFixture().seed })[0]!, x: 20, y: 30, width: 400, height: 300 };
    expect(screenPlacement({ element: screen, viewport: { x: 10, y: -5, zoom: 2 } })).toEqual({ id: 'start', x: 60, y: 50, width: 800, height: 600, zoom: 2 });
  });

  it('saves edit mode only, fences by revision, and ignores stale thumbnail completion', async () => {
    const { seed } = designFixture();
    const saveLayout = vi.fn(async () => true);
    const saveThumbnail = vi.fn(async () => true);
    let release!: (value: string) => void;
    const renderThumbnail = vi.fn(() => new Promise<string>(resolve => { release = resolve; }));
    const sync = createBoardSync({
      board: seed, mode: 'editable', store: { saveLayout, saveThumbnail, read: async () => seed, subscribe: () => () => undefined },
      renderThumbnail,
    });
    const scene = projectBoard({ board: seed });
    expect(await sync.save({ scene })).toBe(false);
    expect(await sync.save({ scene: [{ ...scene[0]!, x: 20 }, scene[1]!] })).toBe(true);
    expect(saveLayout).toHaveBeenCalledWith(expect.objectContaining({ boardId: 'demo', expectedRevision: 0, items: [{ id: 'start', x: 20, y: 0 }] }), expect.anything());
    const pending = sync.thumbnail({ screenId: 'start' });
    sync.update({ board: { ...seed, revision: 1 }, mode: 'read-only' });
    release('artifact-one');
    expect(await pending).toBe(false);
    expect(saveThumbnail).not.toHaveBeenCalled();
    expect(await sync.save({ scene: [{ ...scene[0]!, x: 30 }] })).toBe(false);
  });
});

it('keeps the latest drag while an earlier one is pending and saves it against the acknowledgement', async () => {
  const { seed } = designFixture();
  let acknowledge!: (saved: boolean) => void;
  const saveLayout = vi.fn<import('../../ports.js').BoardStorePort['saveLayout']>()
    .mockImplementationOnce(() => new Promise(resolve => { acknowledge = resolve; }))
    .mockResolvedValue(true);
  const sync = createBoardSync({
    board: seed, mode: 'editable', store: { saveLayout, read: async () => seed, subscribe: () => () => undefined },
  });
  const scene = projectBoard({ board: seed });
  const drag = (x: number) => [{ ...scene[0]!, x }, scene[1]!];
  const first = sync.save({ scene: drag(20) });
  const second = sync.save({ scene: drag(40) });
  const latest = sync.save({ scene: drag(60) });
  expect(saveLayout).toHaveBeenCalledTimes(1);
  acknowledge(true);
  await Promise.all([first, second, latest]);
  expect(saveLayout.mock.calls.map(([request]) => [request.expectedRevision, request.items[0]?.x])).toEqual([[0, 20], [1, 60]]);
});

it('does not quietly drop an edit when the store rejects the revision', async () => {
  const { seed } = designFixture();
  const onConflict = vi.fn();
  const saveLayout = vi.fn(async () => false);
  const sync = createBoardSync({
    board: seed, mode: 'editable', onConflict, store: { saveLayout, read: async () => seed, subscribe: () => () => undefined },
  });
  const scene = projectBoard({ board: seed });
  expect(await sync.save({ scene: [{ ...scene[0]!, x: 20 }, scene[1]!] })).toBe(false);
  expect(onConflict).toHaveBeenCalledOnce();
  expect(await sync.flush()).toBe(false);
  expect(saveLayout).toHaveBeenCalledOnce();
});

it('writes an effective height-only resize without changing the width or the viewport', async () => {
  const { seed, call, store } = designFixture();
  const saveLayout: import('../../ports.js').BoardStorePort['saveLayout'] = async input => {
    await call('design.board.saveLayout', { ...input });
    return true;
  };
  const sync = createBoardSync({
    board: seed, mode: 'editable', store: { saveLayout, read: store.read, subscribe: () => () => undefined },
  });
  const scene = projectBoard({ board: seed });
  await sync.save({ scene: [{ ...scene[0]!, height: 760 }, scene[1]!] });
  const saved = await store.read({ boardId: seed.id });
  expect(saved?.screens[0]).toMatchObject({ width: 800, height: 760, viewportWidth: 800 });
});

it('does not export internal board synchronization or synthetic scene URLs', async () => {
  const board = await import('../index.js');
  for (const name of ['createBoardSync', 'fitOnGrowth', 'createScreenStore', 'sceneId', 'sceneLink']) {
    expect(board).not.toHaveProperty(name);
  }
});
