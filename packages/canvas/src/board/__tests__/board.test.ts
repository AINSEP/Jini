import { describe, expect, it, vi } from 'vitest';
import { createBoardSync, projectBoard, reconcileBoard, screenPlacement } from '../index.js';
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
