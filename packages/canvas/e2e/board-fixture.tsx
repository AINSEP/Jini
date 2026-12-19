import { createRef } from 'react';
import { createRoot } from 'react-dom/client';
import { BoardCanvas, type BoardLayoutHandle, type BoardScenePort, type BoardStorePort } from '@jini-ai/canvas/board';
import { createExcalidrawBoardScene, excalidrawBoardScene } from '@jini-ai/canvas/adapters/excalidraw';
import type { CanvasDrawingElement, CanvasSnapshot } from '@jini-ai/canvas';
import sample from '../examples/event-schedule.json';
import { captureSample } from './capture-fixture.js';

const narrow = new URLSearchParams(location.search).has('narrow');
const key = narrow ? 'canvas-browser-host-board' : 'canvas-browser-regression-board';
const layoutRef = createRef<BoardLayoutHandle>();
const engine = narrow ? createExcalidrawBoardScene({
  UIOptions: { tools: { image: false } }, initialAppState: { viewBackgroundColor: '#f6fffa' },
  minFitZoom: 0.5, overlayCards: true,
}) : excalidrawBoardScene;
let zoom = 0;
const saved = localStorage.getItem(key);
let board: CanvasSnapshot = saved ? JSON.parse(saved) as CanvasSnapshot : sample as CanvasSnapshot;
if (narrow && !saved) {
  const template = board.screens[0]!;
  const screens = Array.from({ length: 12 }, (_, i) => ({ ...template, id: 'card-' + i, x: i * 438 }));
  board = { ...board, screens, startScreenId: screens[0]!.id, hotspots: [] };
}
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
  Surface: (props) => <engine.Surface {...props} onChange={(change) => {
    zoom = change.viewport.zoom;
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

async function componentPreview(html: string) {
  // Only the test runner's saved fixture HTML is passed here. Keep script execution sandboxed.
  const frame = document.createElement('iframe');
  frame.sandbox.add('allow-same-origin');
  const loaded = new Promise<void>(resolve => frame.addEventListener('load', () => resolve(), { once: true }));
  frame.srcdoc = html;
  document.body.append(frame);
  try {
    await loaded;
    const badge = frame.contentDocument!.querySelector('[data-prop="badge"]')!;
    const title = frame.contentDocument!.querySelector('[data-prop="title"]')!;
    return { display: frame.contentWindow!.getComputedStyle(badge).display, title: title.textContent, elements: title.children.length };
  } finally {
    frame.remove();
  }
}

Object.assign(window, { canvasSmoke: {
  cards: () => [...document.querySelectorAll<HTMLElement>('[data-screen-card]')].map(node => node.dataset.screenCard),
  selection: () => selection,
  liveDrawing: () => liveDrawing,
  savedDrawing: () => board.drawing,
  capture: captureSample,
  componentPreview,
  zoom: () => zoom,
  fit: () => layoutRef.current?.fit(),
  changeZoom: (to: number) => layoutRef.current?.zoom({ to }),
  screen: (id: string) => board.screens.find(row => row.id === id),
  hasEditTools,
} });

const editor = <BoardCanvas layoutRef={layoutRef} fixedScreenSize={narrow}
  board={board} mode="editable" store={store} scene={scene} onSelection={ids => { selection = ids; }}
  documents={{
    resolveDocument: ({ screen }) => screen.html,
    renderScreen: ({ screen }) => <article className="sample-card" data-screen-card={screen.id}><h2>{screen.title}</h2></article>,
  }}
/>;

createRoot(document.querySelector('#root')!).render(narrow
  ? <main style={{ width: 580, height: 640 }}>
    <div style={{ height: 100 }} />
    <div style={{ height: 600 }}>{editor}</div>
    <div style={{ height: 200 }} />
  </main>
  : editor);
