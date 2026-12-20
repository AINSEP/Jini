import { createRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BoardCanvas, offlineScreenDocument, type BoardLayoutHandle, type BoardScenePort, type BoardStorePort } from '@jini-ai/canvas/board';
import {
  createExcalidrawBoardScene, excalidrawBoardScene, realSketchEditorEngine, SketchEditor,
  type SketchScene, type SketchSvgExport,
} from '@jini-ai/canvas/adapters/excalidraw';
import { PrototypePlayer, type PrototypeMeasureRequest } from '@jini-ai/canvas/prototype';
import { createBrowserMeasure } from '@jini-ai/canvas/adapters/browser-capture';
import type { CanvasDrawingElement, CanvasSnapshot } from '@jini-ai/canvas';
import sample from '../examples/event-schedule.json';
import { captureSample, measureSample } from './capture-fixture.js';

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
  measure: measureSample,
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

const root = createRoot(document.querySelector('#root')!);
root.render(new URLSearchParams(location.search).has('prototype') ? <PrototypeFixture />
  : new URLSearchParams(location.search).has('drawing') ? <DrawingExportFixture /> : narrow
  ? <main style={{ width: 580, height: 640 }}>
    <div style={{ height: 100 }} />
    <div style={{ height: 600 }}>{editor}</div>
    <div style={{ height: 200 }} />
  </main>
  : editor);

const drawingExports = { svg: [] as { namespace: string | null; path: string | null; mime: string }[], png: [] as string[] };
let blockDrawingExport = false;
Object.assign(window, { drawingExports, blockDrawingExport: () => { blockDrawingExport = true; } });

const drawingDependencies = { engine: {
  ...realSketchEditorEngine,
  async exportToSvg(input: Parameters<NonNullable<typeof realSketchEditorEngine.exportToSvg>>[0]) {
    const svg = await realSketchEditorEngine.exportToSvg!(input);
    // Change only the renderer's result to exercise the editor's validation before host delivery.
    if (blockDrawingExport) {
      const image = svg.ownerDocument.createElementNS(svg.namespaceURI, 'image');
      image.setAttribute('href', 'https://example.invalid/drawing.png');
      svg.append(image);
    }
    return svg;
  },
} };

async function saveDrawingSvg({ bytes, mime }: SketchSvgExport) {
  const drawing = new DOMParser().parseFromString(new TextDecoder().decode(bytes), mime);
  drawingExports.svg.push({
    mime,
    namespace: drawing.documentElement.namespaceURI,
    path: drawing.querySelector('path')?.getAttribute('d') ?? null,
  });
}

function DrawingExportFixture() {
  const [drawing, setDrawing] = useState<SketchScene>({ elements: [], appState: null, files: {} });
  return <SketchEditor dependencies={drawingDependencies} scene={drawing} onSceneChange={setDrawing}
    fileName="fixture.sketch" onSave={() => true} onExportSvg={saveDrawingSvg}
    onExportImage={(base64, fileName) => {
      const signature = Array.from(atob(base64).slice(0, 8), char => char.charCodeAt(0));
      drawingExports.png.push(`${fileName}:${signature.join(',')}`);
      return true;
    }}
  />;
}

function PrototypeFixture() {
  // This fixture mounts once and does not expose a store or mutation callback to the player.
  const frame = { x: 0, y: 0, width: 400, height: 400, viewportWidth: 400, scale: 0.5 };
  const flow: CanvasSnapshot = {
    ...sample as CanvasSnapshot, id: 'prototype', revision: 0, startScreenId: 'start',
    screens: [
      { ...frame, id: 'start', title: 'Start screen', html: `
        <div data-agent-element="Outer" style="position:absolute;left:20px;top:20px;width:200px;height:150px">
          <a data-agent-element="Next screen" target="_top" href="/hostile-navigation"
            style="position:absolute;left:20px;top:40px;width:100px;height:50px">Linked text</a>
          <img src="data:image/png;base64,invalid" onerror="parent.postMessage('prototype-script-ran','*')">
        </div>
        <a href="/hostile-navigation" target="_top" download style="position:absolute;left:300px;top:20px">Download</a>` },
      { ...frame, id: 'second', title: 'Second screen', html: '<button data-agent-element="Open overlay" style="margin:30px">Open</button>' },
      { ...frame, id: 'overlay', title: 'Details overlay', html: '<button data-agent-element="Close details">Close details</button>' },
    ],
    hotspots: [
      { id: 'outer', screenId: 'start', handle: 'Outer', action: 'back' },
      { id: 'next', screenId: 'start', handle: 'Next screen', action: 'navigate', targetId: 'second' },
      { id: 'hover', screenId: 'second', handle: 'Open overlay', action: 'overlay', targetId: 'overlay', trigger: 'hover' },
      { id: 'close', screenId: 'overlay', handle: 'Close details', action: 'back' },
    ],
  };
  const errors: string[] = [];
  const principal = { id: 'prototype-owner', kind: 'user' as const, roles: [] };
  const measure = ({ screen, body, viewport, handles, signal }: PrototypeMeasureRequest) =>
    createBrowserMeasure({
      document,
      resolveDocument: async () => ({
        boardId: flow.id, principalId: principal.id, revision: flow.revision, screenId: screen.id,
        html: offlineScreenDocument({ body, viewportWidth: viewport.width }), viewport, assertCurrent: () => true,
      }),
    }).measure({ board: flow, principal, screenId: screen.id, handles }, { signal });
  Object.assign(window, { prototypeStatus: () => ({ errors, revision: flow.revision, saved: localStorage.getItem(key) }) });
  window.addEventListener('message', event => {
    if (event.data === 'prototype-script-ran') errors.push(event.data);
  }, { once: true });
  return <PrototypePlayer board={flow} measure={measure} documents={{ resolveDocument: ({ screen }) => screen.html }}
    onError={error => errors.push(error.code)} />;
}
