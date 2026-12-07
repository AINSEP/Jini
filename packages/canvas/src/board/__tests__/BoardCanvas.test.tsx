import { fireEvent, render } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { designFixture } from '../../__tests__/design-fixture.js';
import { BoardCanvas, type BoardCanvasProps, type BoardScenePort } from '../index.js';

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
