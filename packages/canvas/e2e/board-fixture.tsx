import { createRoot } from 'react-dom/client';
import { BoardCanvas, type BoardScenePort, type BoardStorePort } from '@jini-ai/canvas/board';
import { excalidrawBoardScene } from '@jini-ai/canvas/adapters/excalidraw';
import type { CanvasDrawingElement, CanvasSnapshot } from '@jini-ai/canvas';
import sample from '../examples/event-schedule.json';
import { captureSample } from './capture-fixture.js';

const key = 'canvas-browser-regression-board';
const saved = localStorage.getItem(key);
let board: CanvasSnapshot = saved ? JSON.parse(saved) as CanvasSnapshot : sample as CanvasSnapshot;
let selection: readonly string[] = [];
let liveDrawing: readonly CanvasDrawingElement[] = [];
const listeners = new Set<(board: CanvasSnapshot) => void>();

const store: BoardStorePort = {
  read: async () => board,
  subscribe: ({ onSnapshot }) => {
    listeners.add(onSnapshot);
    return () => { listeners.delete(onSnapshot); };
  },
  saveLayout: async ({ expectedRevision, drawing, items }) => {
    if (board.revision !== expectedRevision) return false;
    const place = <T extends { readonly id: string },>(row: T): T => ({ ...row, ...items.find(item => item.id === row.id) });
    board = { ...board, revision: board.revision + 1, screens: board.screens.map(place), items: board.items.map(place), drawing };
    // A browser reload must reconstruct the editor from the saved record, not the previous React tree.
    localStorage.setItem(key, JSON.stringify(board));
    for (const listener of listeners) listener(board);
    return true;
  },
};

const scene: BoardScenePort = {
  Surface: (props) => <excalidrawBoardScene.Surface {...props} onChange={(change) => {
    liveDrawing = change.scene.flatMap(row => row.drawing ? [row.drawing] : []);
    props.onChange(change);
  }} />,
};

function hasEditTools(): boolean {
  const tools = ['selection', 'rectangle', 'hand', 'arrow', 'text', 'freedraw', 'image', 'eraser'];
  const controls = ['[data-testid="button-undo"]', '[data-testid="button-redo"]', '[data-testid="main-menu-trigger"]', 'label[title="Library"]'];
  const selector = (id: string): string => `[data-testid="toolbar-${id}"]`;
  return tools.every(id => Boolean(document.querySelector(selector(id))?.closest('label')?.getBoundingClientRect().width))
    && controls.every(query => Boolean(document.querySelector(query)?.getBoundingClientRect().width));
}

Object.assign(window, { canvasSmoke: {
  cards: () => [...document.querySelectorAll<HTMLElement>('[data-screen-card]')].map(node => node.dataset.screenCard),
  selection: () => selection,
  liveDrawing: () => liveDrawing,
  savedDrawing: () => board.drawing,
  capture: captureSample,
  hasEditTools,
} });

createRoot(document.querySelector('#root')!).render(<BoardCanvas
  board={board} mode="editable" store={store} scene={scene} onSelection={ids => { selection = ids; }}
  documents={{
    resolveDocument: ({ screen }) => screen.html,
    renderScreen: ({ screen }) => <article className="sample-card" data-screen-card={screen.id}><h2>{screen.title}</h2></article>,
  }}
/>);
