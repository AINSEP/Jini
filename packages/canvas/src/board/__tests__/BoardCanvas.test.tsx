import { createRef, useEffect } from 'react';
import { act, fireEvent, render } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { designFixture } from '../../__tests__/design-fixture.js';
import { gridaSnapPort } from '../../adapters/grida-snap/index.js';
import { screenFrameOptions } from '../BoardCanvas.js';
import { sceneChangeGeometry } from '../board-hooks.js';
import { BoardCanvas, type BoardCanvasProps, type BoardLayoutHandle, type BoardScenePort } from '../index.js';

it('corrects a live drag, shows only the matched board edge and saves the corrected position', async () => {
  const { seed } = designFixture();
  const layoutRef = createRef<BoardLayoutHandle>();
  const controller = { fit: vi.fn(), replaceScene: vi.fn() };
  const saveLayout = vi.fn(async () => true);
  const onPlacement = vi.fn();
  const snap = { ...gridaSnapPort, snap: vi.fn(gridaSnapPort.snap) };
  const scene: BoardScenePort = {
    Surface({ initialScene, onConnect, onChange }) {
      useEffect(() => onConnect(controller), [onConnect]);
      const move = (x: number, dragging: boolean) => onChange({
        dragging, selectedIds: ['start'], viewport: { zoom: 2, x: -500, y: 7 },
        scene: [{ ...initialScene[0]!, x, y: 190 }, ...initialScene.slice(1)],
      });
      return <div>
        <button onClick={() => move(48, false)}>Nudge</button>
        <button onClick={() => move(48, true)}>Drag</button>
        <button onClick={() => move(50, true)}>Echo</button>
        <button onClick={() => move(50, false)}>Release</button>
      </div>;
    },
  };
  const props: BoardCanvasProps = {
    board: seed, mode: 'editable', layoutRef, scene, onPlacement,
    documents: { resolveDocument: () => '' },
    store: { read: async () => seed, subscribe: () => () => undefined, saveLayout },
  };
  const mounted = render(<BoardCanvas {...props} />);
  fireEvent.click(mounted.getByText('Drag'));
  mounted.rerender(<BoardCanvas {...props} snap={snap} mode="read-only" />);
  fireEvent.click(mounted.getByText('Drag'));
  mounted.rerender(<BoardCanvas {...props} snap={snap} />);
  fireEvent.click(mounted.getByText('Nudge'));
  expect(snap.snap).not.toHaveBeenCalled();
  expect(controller.replaceScene).not.toHaveBeenCalled();
  expect(mounted.queryByTestId('smart-guides')).toBeNull();

  fireEvent.click(mounted.getByText('Drag'));
  expect(snap.snap).toHaveBeenCalledExactlyOnceWith({
    agents: [{ x: 48, y: 190 }, { x: 448, y: 490 }, { x: 848, y: 790 }],
    anchors: [{ x: 850, y: 0 }, { x: 1250, y: 300 }, { x: 1650, y: 600 }], threshold: 2.5,
  });
  expect(controller.replaceScene.mock.calls[0]?.[0]).toMatchObject({
    dragging: true, scene: [{ id: 'start', x: 50, y: 190 }, { id: 'detail', x: 850, y: 0 }],
  });
  expect(onPlacement).toHaveBeenCalledWith(expect.objectContaining({ id: 'start', x: -900, y: 394 }));
  expect(mounted.getByTestId('guide-line').style.left).toBe('700px');
  fireEvent.click(mounted.getByText('Echo'));
  expect(controller.replaceScene).toHaveBeenCalledTimes(1);
  expect(mounted.getByTestId('guide-line').style.left).toBe('700px');
  fireEvent.click(mounted.getByText('Release'));
  expect(mounted.queryByTestId('smart-guides')).toBeNull();
  expect(await layoutRef.current!.flushLayout()).toBe(true);
  expect(saveLayout).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ items: [{ id: 'start', x: 50, y: 190 }] }), {});
});

it('routes supported image drops with the live board fence only in editable mode', () => {
  const { seed } = designFixture();
  const placeImage = vi.fn();
  const scene: BoardScenePort = { Surface: () => <div data-testid="board-engine" /> };
  const props: BoardCanvasProps = {
    board: seed, mode: 'editable', scene, placeImage,
    documents: { resolveDocument: ({ screen }) => screen.html },
    store: { read: async () => seed, subscribe: () => () => undefined, saveLayout: async () => false },
  };
  const mounted = render(<BoardCanvas {...props} />);
  const engine = mounted.getByTestId('board-engine');
  const png = new File(['image'], 'sample.png', { type: 'image/png' });
  const svg = new File(['image'], 'sample.svg', { type: 'image/svg+xml' });
  fireEvent.drop(engine, { dataTransfer: { files: [svg] } });
  fireEvent.drop(engine, { dataTransfer: { files: [png] }, clientX: 40, clientY: 50 });
  expect(placeImage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ boardId: seed.id, expectedRevision: 0, file: png }));
  mounted.rerender(<BoardCanvas {...props} mode="ai-driven" />);
  fireEvent.drop(engine, { dataTransfer: { files: [png] } });
  expect(placeImage).toHaveBeenCalledTimes(1);
});

it('renders vector items through the document image port', () => {
  const { seed } = designFixture();
  const vector = { id: 'blob', kind: 'vector' as const, x: 4, y: 6, width: 20, height: 10,
    path: { d: 'M0,0 h20 v10 h-20 z', fillRule: 'evenodd' as const }, fill: '#fff', stroke: '#000' };
  const board = { ...seed, items: [vector] };
  const renderImage = vi.fn(() => <span>vector card</span>);
  const scene: BoardScenePort = {
    Surface: ({ initialScene, renderItem }) => <div>{initialScene.map(row => <div key={row.id}>{renderItem(row)}</div>)}</div>,
  };
  const mounted = render(<BoardCanvas board={board} scene={scene} mode="read-only"
    documents={{ resolveDocument: () => '', renderImage }}
    store={{ read: async () => board, subscribe: () => () => undefined, saveLayout: async () => false }} />);
  expect(mounted.getByText('vector card')).toBeInTheDocument();
  expect(renderImage).toHaveBeenCalledWith(expect.objectContaining({
    element: expect.objectContaining({ id: 'blob', kind: 'vector', path: vector.path, fill: '#fff', stroke: '#000' }),
    board: expect.objectContaining({ id: 'demo' }),
  }));
});

it('flushes the last debounced edit on unmount and surfaces a rejected save', async () => {
  const { seed } = designFixture();
  const saveLayout = vi.fn(async () => false);
  const onSaveFailure = vi.fn();
  const scene: BoardScenePort = {
    Surface: ({ initialScene, onChange }) => <button onClick={() => onChange({
      scene: [{ ...initialScene[0]!, x: 55 }, ...initialScene.slice(1)],
      selectedIds: [], viewport: { x: 0, y: 0, zoom: 1 },
    })}>Move card</button>,
  };
  const mounted = render(<BoardCanvas board={seed} scene={scene} mode="editable" onSaveFailure={onSaveFailure}
    documents={{ resolveDocument: ({ screen }) => screen.html }}
    store={{ read: async () => seed, subscribe: () => () => undefined, saveLayout }} />);
  fireEvent.click(mounted.getByRole('button', { name: 'Move card' }));
  expect(saveLayout).not.toHaveBeenCalled();
  mounted.unmount();
  await vi.waitFor(() => expect(onSaveFailure).toHaveBeenCalledWith('layout'));
  expect(saveLayout).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    boardId: seed.id, expectedRevision: 0, items: [{ id: 'start', x: 55, y: 0 }],
  }), expect.anything());
});

it('exposes a narrow editable board, refreshes on late scrolling and keeps card dimensions fixed', async () => {
  const { seed } = designFixture();
  const layoutRef = createRef<BoardLayoutHandle>();
  const controller = { fit: vi.fn(), refresh: vi.fn(), zoom: vi.fn(), replaceScene: vi.fn() };
  const saveLayout = vi.fn(async () => true);
  const pressed = vi.fn();
  const scene: BoardScenePort = {
    Surface({ initialScene, onConnect, onChange, renderItem }) {
      useEffect(() => onConnect(controller), [onConnect]);
      const card = initialScene[0]!;
      return <div data-testid="surface">
        {renderItem(card)}
        <button onClick={() => onChange({
          scene: [{ ...card, x: 40, width: 110, height: 900 }, ...initialScene.slice(1)],
          selectedIds: [], viewport: { x: 0, y: 0, zoom: 1 },
        })}>Move and resize</button>
      </div>;
    },
  };
  const mounted = render(<main style={{ width: 580 }}><BoardCanvas
    layoutRef={layoutRef} board={seed} scene={scene} mode="editable" fixedScreenSize interactiveCards autoFit={false}
    documents={{ resolveDocument: () => '', renderScreen: () => <button onClick={pressed}>Open card</button> }}
    store={{ read: async () => seed, subscribe: () => () => undefined, saveLayout }}
  /></main>);
  expect(controller.fit).not.toHaveBeenCalled();
  const ancestor = mounted.getByRole('main');
  ancestor.style.overflow = 'auto';
  fireEvent.scroll(ancestor);
  expect(controller.refresh).toHaveBeenCalledTimes(1);
  const button = mounted.getByRole('button', { name: 'Open card' });
  expect(button.parentElement?.style.pointerEvents).toBe('auto');
  fireEvent.click(button);
  expect(pressed).toHaveBeenCalledOnce();
  fireEvent.click(mounted.getByRole('button', { name: 'Move and resize' }));
  expect(await layoutRef.current!.flushLayout()).toBe(true);
  expect(saveLayout).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ items: [{ id: 'start', x: 40, y: 0 }] }), {});
  layoutRef.current!.zoom({ to: 0.65 });
  layoutRef.current!.fit();
  expect(controller.zoom).toHaveBeenCalledWith({ to: 0.65 });
  expect(controller.fit.mock.calls[0]?.[0].scene[0]).toMatchObject({ x: 40, width: 800, height: 600 });
  mounted.unmount();
  fireEvent.scroll(ancestor);
  expect(controller.refresh).toHaveBeenCalledTimes(1);
});

it('lets a host discard a conflicting draft in place and save another move', async () => {
  const { seed } = designFixture();
  const saveLayout = vi.fn(async () => true).mockResolvedValueOnce(false);
  const scene: BoardScenePort = {
    Surface: ({ initialScene, onChange, mode }) => <button disabled={mode !== 'editable'} onClick={() => onChange({
      scene: [{ ...initialScene[0]!, x: 50 }, ...initialScene.slice(1)], selectedIds: [], viewport: { x: 0, y: 0, zoom: 1 },
    })}>Shift screen</button>,
  };
  const layoutRef = createRef<BoardLayoutHandle>();
  const mounted = render(<BoardCanvas board={seed} mode="editable" layoutRef={layoutRef} scene={scene}
    renderLayoutConflict={({ discardConflict }) => <button onClick={discardConflict}>Use host version</button>}
    documents={{ resolveDocument: () => '' }}
    store={{ read: async () => seed, subscribe: () => () => undefined, saveLayout }}
  />);
  const move = mounted.getByRole('button', { name: 'Shift screen' });
  fireEvent.click(move);
  await act(async () => { expect(await layoutRef.current!.flushLayout()).toBe(false); });
  expect(move.hasAttribute('disabled')).toBe(true);
  expect(mounted.queryByRole('alert')).toBeNull();
  fireEvent.click(mounted.getByRole('button', { name: 'Use host version' }));
  expect(move.hasAttribute('disabled')).toBe(false);
  fireEvent.click(move);
  expect(await layoutRef.current!.flushLayout()).toBe(true);
  expect(saveLayout).toHaveBeenCalledTimes(2);
  mounted.unmount();
});

it('keeps the projected screen size while reconciling a move outside of drag', () => {
  const projected = [{ id: 'a', kind: 'screen' as const, x: 0, y: 0, width: 300, height: 200 }];
  const change = {
    scene: [{ ...projected[0]!, x: 10, y: 20, width: 10, height: 20 }],
    selectedIds: ['a'], viewport: { x: 0, y: 0, zoom: 1 },
  };
  const snap = { ...gridaSnapPort, snap: vi.fn(gridaSnapPort.snap) };
  const { scene, next, matches } = sceneChangeGeometry({ change, projected, fixedScreenSize: true, screens: [], snap });
  expect(next).toBe(scene);
  expect(next).toStrictEqual([{ ...projected[0]!, x: 10, y: 20 }]);
  expect(matches).toStrictEqual([]);
  expect(snap.snap).not.toHaveBeenCalled();
});

it('passes only supplied frame integrations, including empty lists', () => {
  expect(screenFrameOptions(undefined, {})).toStrictEqual({});
  expect(screenFrameOptions([], { snap: gridaSnapPort, measurements: [] })).toStrictEqual({
    marks: [], snap: gridaSnapPort, measurements: [],
  });
});
