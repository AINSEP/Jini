import { expect, it, vi } from 'vitest';
import { designFixture } from '../../__tests__/design-fixture.js';
import { createBoardSync } from '../board-sync.js';
import { retriesRejectedWrite } from '../layout-sync.js';
import { arrangeBoard, layoutEdit, projectBoard, rebaseLayout, saveBoardLayout, type BoardStorePort } from '../index.js';

function fixture() {
  const { seed } = designFixture();
  const onConflict = vi.fn();
  const saveLayout = vi.fn<BoardStorePort['saveLayout']>().mockResolvedValue(true);
  const sync = createBoardSync({
    board: seed, mode: 'editable', onConflict, store: { saveLayout, read: async () => seed, subscribe: () => () => undefined },
  });
  const scene = projectBoard({ board: seed }).map(row => row.id === 'start' ? { ...row, x: 60 } : row);
  const measured = { ...seed, revision: 1, screens: [seed.screens[0]!, { ...seed.screens[1]!, height: 780 }] };
  return { seed, onConflict, saveLayout, sync, scene, measured };
}

it('exports pure layout helpers and keeps host measurements when a separate card moves', async () => {
  const { seed, onConflict, saveLayout, sync, scene, measured } = fixture();
  expect(sync.stage({ scene })).toBe(true);
  sync.update({ board: measured, mode: 'editable' });
  expect(await sync.flush()).toBe(true);
  const rebased = rebaseLayout({ base: seed, board: measured, scene })!;
  const edit = layoutEdit({ board: measured, scene: rebased })!;
  expect(edit).toEqual({ boardId: seed.id, expectedRevision: 1, items: [{ id: 'start', x: 60, y: 0 }], drawing: [] });
  expect(saveLayout).toHaveBeenCalledExactlyOnceWith(edit, {});
  const next = saveBoardLayout({ board: measured, input: { ...edit } });
  expect(next.screens[1]).toBe(measured.screens[1]);
  expect(arrangeBoard({ board: measured, input: { items: edit.items } })).toEqual(next);
  expect(onConflict).not.toHaveBeenCalled();
});

it('retries a rejected in-flight revision once with the latest drag and remote drawing', async () => {
  const { sync, saveLayout, scene, measured } = fixture();
  const drawing = [{ id: 'line', type: 'line', x: 0, y: 0, version: 1 }];
  saveLayout.mockImplementationOnce(async () => {
    sync.update({ board: { ...measured, drawing }, mode: 'editable' });
    return false;
  });
  const saving = sync.save({ scene });
  sync.stage({ scene: [{ ...scene[0]!, x: 75 }, scene[1]!] });
  expect(await saving).toBe(true);
  expect(saveLayout.mock.calls.map(([edit]) => [edit.expectedRevision, edit.items, edit.drawing])).toEqual([
    [0, [{ id: 'start', x: 60, y: 0 }], []], [1, [{ id: 'start', x: 75, y: 0 }], drawing],
  ]);
});

it('stops on overlap until the owner discards the pending edit, then accepts a new move', async () => {
  const { sync, saveLayout, scene, measured, onConflict } = fixture();
  const updated = { ...measured, screens: [{ ...measured.screens[0]!, x: 44 }] };
  sync.stage({ scene });
  sync.update({ board: updated, mode: 'editable' });
  expect(await sync.flush()).toBe(false);
  expect(await sync.flush()).toBe(false);
  expect(saveLayout).not.toHaveBeenCalled();
  expect(onConflict).toHaveBeenCalledOnce();
  expect(sync.discardConflict()).toBe(updated);
  expect(await sync.save({ scene: [scene[0]!] })).toBe(true);
  expect(saveLayout.mock.calls[0]?.[0]).toMatchObject({ expectedRevision: 1, items: [{ id: 'start', x: 60 }] });
});

it('rejects concurrent drawing replacement, removed cards, and different boards', () => {
  const { seed, measured, scene } = fixture();
  const drawing = [{ id: 'line', type: 'line', x: 0, y: 0, version: 1 }];
  const drawn = projectBoard({ board: { ...seed, drawing } });
  expect(rebaseLayout({ base: seed, board: { ...measured, drawing }, scene: drawn })).toBeUndefined();
  expect(rebaseLayout({ base: seed, board: { ...measured, screens: [] }, scene })).toBeUndefined();
  expect(rebaseLayout({ base: seed, board: { ...measured, id: 'other' }, scene })).toBeUndefined();
});

it('does not keep retrying a store that publishes another revision on every rejection', async () => {
  const { sync, saveLayout, scene, measured, onConflict } = fixture();
  saveLayout.mockImplementation(async ({ expectedRevision }) => {
    sync.update({ board: { ...measured, revision: expectedRevision + 1 }, mode: 'editable' });
    return false;
  });
  expect(await sync.save({ scene })).toBe(false);
  expect(saveLayout.mock.calls.map(([edit]) => edit.expectedRevision)).toEqual([0, 1]);
  expect(onConflict).toHaveBeenCalledOnce();
});

it('retries a rejected layout write once, and only against a revision delivered during the CAS', () => {
  const { seed: base, measured: latest } = fixture();
  expect(retriesRejectedWrite({ retried: false, latest, base })).toBe(true);
  expect(retriesRejectedWrite({ retried: true, latest, base })).toBe(false);
  expect(retriesRejectedWrite({ retried: false, latest: base, base })).toBe(false);
  expect(retriesRejectedWrite({ retried: false, latest: base, base: latest })).toBe(false);
});
