import { expect, it, vi } from 'vitest';
import { CaptureUpdateAction } from '@excalidraw/excalidraw';
import { designFixture } from '../../../__tests__/design-fixture.js';
import type { BoardSceneElement } from '../../../board/ports.js';
import { projectBoard } from '../../../board/scene.js';
import { boardElements, fromBoardElements, replaceBoardElements } from '../board-scene.js';
import { zoomBoard } from '../board-viewport.js';
import type { ExcalidrawImperativeAPI } from '../types.js';

it.each([false, true])('updates only moved cards and skips identical projections (overlay %s)', overlay => {
  const scene = projectBoard({ board: designFixture().seed });
  const original = boardElements(scene, { overlay });
  const updateScene = vi.fn();
  const api = { getSceneElementsIncludingDeleted: () => original, updateScene } as unknown as ExcalidrawImperativeAPI;
  expect(original[0]?.type).toBe(overlay ? 'rectangle' : 'embeddable');
  expect(Boolean(original[0]?.link)).toBe(!overlay);
  replaceBoardElements({ api, scene: scene.map(row => ({ ...row })), overlay });
  expect(updateScene).not.toHaveBeenCalled();
  replaceBoardElements({ api, scene: [{ ...scene[0]!, x: 40 }, scene[1]!], overlay });
  expect(updateScene).toHaveBeenCalledOnce();
  const update = updateScene.mock.calls[0]![0];
  expect(update.captureUpdate).toBe(CaptureUpdateAction.NEVER);
  expect(update.elements[0].x).toBe(40);
  expect(update.elements[0].version).toBeGreaterThan(original[0]!.version);
  expect(update.elements[1]).toBe(original[1]);

  replaceBoardElements({ api, scene: [{ ...scene[0]!, x: 50, y: 20 }, scene[1]!], overlay, dragging: true });
  const snap = updateScene.mock.calls[1]![0];
  expect(snap.captureUpdate).toBe(CaptureUpdateAction.EVENTUALLY);
  expect(snap.elements[0]).toMatchObject({ x: 50, y: 20, seed: original[0]!.seed, type: original[0]!.type });
  expect(snap.elements[0].version).toBeGreaterThan(original[0]!.version);
  expect(snap.elements[1]).toBe(original[1]);
});

it('keeps a vector card as a host element with its path instead of a free drawing', () => {
  const vector: BoardSceneElement = { id: 'blob', kind: 'vector', x: 0, y: 0, width: 20, height: 10,
    path: { d: 'M0,0 h20 v10 h-20 z', fillRule: 'evenodd' }, fill: '#fff', stroke: '#000' };
  const [element] = boardElements([vector]);
  expect(element?.type).toBe('embeddable');
  expect(fromBoardElements({ elements: [element!], known: new Map([['blob', vector]]) }))
    .toMatchObject([{ id: 'blob', kind: 'vector', path: vector.path }]);
});

it('centres zoom in the editor without creating undo entries or accepting non-finite zoom', () => {
  const updateScene = vi.fn();
  const api = { getAppState: () => ({ width: 580, height: 600, zoom: { value: 1 }, scrollX: 20, scrollY: 40 }),
    updateScene } as unknown as ExcalidrawImperativeAPI;
  zoomBoard({ api, action: { to: Number.NaN } });
  expect(updateScene).not.toHaveBeenCalled();
  zoomBoard({ api, action: { to: 0.5 } });
  expect(updateScene).toHaveBeenCalledExactlyOnceWith({
    captureUpdate: CaptureUpdateAction.NEVER, appState: { zoom: { value: 0.5 }, scrollX: 310, scrollY: 340 },
  });
  zoomBoard({ api, action: 'in' });
  zoomBoard({ api, action: 'out' });
  expect(updateScene.mock.calls.map(([update]) => update.appState.zoom.value)).toEqual([0.5, 1.25, 0.8]);
});
