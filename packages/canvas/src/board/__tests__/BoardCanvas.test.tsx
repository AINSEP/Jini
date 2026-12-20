import { createRef, useEffect, type ComponentProps } from 'react';
import { act, fireEvent, render } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { designFixture } from '../../__tests__/design-fixture.js';
import { BoardCanvas, type BoardCanvasProps, type BoardCardDrag, type BoardLayoutHandle, type BoardScenePort } from '../index.js';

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

it('adjusts an editable group once and clears transient drag guides without replacing the scene', async () => {
  const { seed } = designFixture();
  const template = seed.screens[0]!;
  const board = { ...seed, screens: [0, 230, 450, 700].map((x, index) => ({
    ...template, id: 'card-' + index, x, width: 200, height: 200, viewportWidth: 400,
  })) };
  const driver = createRef<ComponentProps<BoardScenePort['Surface']>>();
  const replaceScene = vi.fn();
  const controller = { fit: vi.fn(), replaceScene };
  const scene: BoardScenePort = {
    supportsDragAdjustment: true,
    Surface(props) {
      useEffect(() => props.onConnect(controller), [props.onConnect]);
      driver.current = props;
      return null;
    },
  };
  const snap = vi.fn((request: Parameters<NonNullable<BoardCanvasProps['snap']>['snap']>[0]) => request.axis === 'y'
    ? { delta: -3, hits: [{ movingIndex: 0, targetIndex: 0 }] } : { delta: 0, hits: [] });
  const layoutRef = createRef<BoardLayoutHandle>();
  const saveLayout = vi.fn(async () => false);
  const props: BoardCanvasProps = {
    board, scene, layoutRef, mode: 'editable', snap: { snap, measure: ({ to }) => ({ dx: to.x, dy: to.y, distance: Math.hypot(to.x, to.y) }) },
    store: { read: async () => board, subscribe: () => () => undefined, saveLayout },
    documents: { resolveDocument: () => '' },
  };
  const mounted = render(<BoardCanvas {...props} />);
  const original = driver.current!.initialScene;
  const elements = original.slice(1, 3).map(row => ({ ...row, x: row.x + 8, y: 3 }));
  const viewport = { x: 0, y: 0, zoom: 1 };
  const drag: BoardCardDrag = { kind: 'move', elements, viewport };
  function adjust(value: BoardCardDrag | null) {
    let result;
    act(() => { result = driver.current!.adjustCardDrag!(value); });
    return result;
  }
  expect(adjust(drag)).toEqual({ x: 2, y: -3 });
  expect(snap).toHaveBeenCalledTimes(2);
  expect([...mounted.container.querySelectorAll('[data-canvas-drag-gap]')].map(node => node.textContent)).toEqual(['40', '40']);
  expect(mounted.container.querySelectorAll('[data-canvas-drag-guides] line')).toHaveLength(3);
  expect(adjust(null)).toEqual({ x: 0, y: 0 });
  expect(mounted.container.querySelector('[data-canvas-drag-guides]')).toBeNull();
  expect(adjust({ ...drag, kind: 'resize' })).toEqual({ x: 0, y: 0 });
  expect(adjust({ ...drag, elements: [{ ...elements[0]!, kind: 'drawing' }] })).toEqual({ x: 0, y: 0 });
  expect(snap).toHaveBeenCalledTimes(2);
  expect(saveLayout).not.toHaveBeenCalled();

  const moved = elements.map(row => ({ ...row, x: row.x + 2, y: row.y - 3 }));
  act(() => driver.current!.onChange({ scene: [original[0]!, ...moved, original[3]!], selectedIds: moved.map(row => row.id), viewport }));
  await act(async () => { expect(await layoutRef.current!.flushLayout()).toBe(false); });
  expect(saveLayout).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    items: [{ id: 'card-1', x: 240, y: 0 }, { id: 'card-2', x: 460, y: 0 }],
  }), {});
  expect(replaceScene).not.toHaveBeenCalled();
  expect(adjust(drag)).toEqual({ x: 0, y: 0 });
  act(() => { expect(layoutRef.current!.discardConflict()).toBe(true); });
  mounted.rerender(<BoardCanvas {...props} mode="read-only" />);
  expect(adjust(drag)).toEqual({ x: 0, y: 0 });
  expect(snap).toHaveBeenCalledTimes(2);
});
