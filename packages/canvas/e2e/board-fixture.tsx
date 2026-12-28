import { createRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BoardCanvas, offlineScreenDocument, type BoardLayoutHandle, type BoardScenePort, type BoardStorePort } from '@jini-ai/canvas/board';
import {
  createExcalidrawBoardScene, excalidrawBoardScene, realSketchEditorEngine, SketchEditor,
  type SketchScene, type SketchSvgExport,
} from '@jini-ai/canvas/adapters/excalidraw';
import { PrototypePlayer, type PrototypeMeasureRequest } from '@jini-ai/canvas/prototype';
import { createBrowserMeasure } from '@jini-ai/canvas/adapters/browser-capture';
import { createSourceAnalysis } from '@jini-ai/canvas/adapters/parse5';
import { ComponentPanel, type ComponentPanelProps, GuidesPanel, InspectPanel, LayoutPanel, LintPanel, type GuidesPanelProps, type InspectPanelProps, type LayoutPanelProps, type LintPanelProps } from '@jini-ai/canvas/panels';
import type { CanvasDrawingElement, CanvasScreenInspection, CanvasScreenLint, CanvasSnapshot } from '@jini-ai/canvas';
import sample from '../examples/event-schedule.json';
import { auditSample, captureSample, contrastSample, measureConstraintResize, measureGridTracks, measureSample, svgSample } from './capture-fixture.js';

const params = new URLSearchParams(location.search);
const narrow = params.has('narrow');
const rulers = params.has('rulers');
const smartGuides = params.has('smart-guides');
const vectorMode = params.get('vector');
const screenToolsKey = 'canvas-browser-screen-tools-board';
const boardKey = narrow ? 'canvas-browser-host-board' : 'canvas-browser-regression-board';
const key = smartGuides ? 'canvas-browser-smart-guides' : vectorMode ? `canvas-browser-vector-${vectorMode}`
  : rulers ? 'canvas-browser-rulers' : params.has('screen-tools') ? screenToolsKey : boardKey;
const layoutRef = createRef<BoardLayoutHandle>();
const nativeSnap = createExcalidrawBoardScene({ overlayCards: true, initialAppState: { objectsSnapModeEnabled: true } });
const engine = smartGuides ? nativeSnap : narrow ? createExcalidrawBoardScene({
  UIOptions: { tools: { image: false } }, initialAppState: { viewBackgroundColor: '#f6fffa' },
  minFitZoom: 0.5, overlayCards: true,
}) : (rulers || vectorMode === 'overlay') ? createExcalidrawBoardScene({ overlayCards: true }) : excalidrawBoardScene;
let zoom = 0;
const saved = localStorage.getItem(key);
let board: CanvasSnapshot = saved ? JSON.parse(saved) as CanvasSnapshot : sample as CanvasSnapshot;
if (narrow && !saved) {
  const template = board.screens[0]!;
  const screens = Array.from({ length: 12 }, (_, i) => ({ ...template, id: 'card-' + i, x: i * 438 }));
  board = { ...board, screens, startScreenId: screens[0]!.id, hotspots: [] };
}
// Seed the board directly so the fixture exercises the card without a geometry adapter or image resolver.
if (vectorMode && !saved) {
  board = { ...board, screens: [], hotspots: [], drawing: [], items: [{
    id: 'vector-ring', kind: 'vector', x: 500, y: 250, width: 240, height: 240, scale: 0.75,
    path: { d: 'M 0 0 L 100 0 L 100 100 L 0 100 Z M 25 25 L 75 25 L 75 75 L 25 75 Z',
      fillRule: 'evenodd', viewWidth: 100, viewHeight: 100 },
    fill: '#126dc4', stroke: 'none',
  }] };
}
if (rulers) {
  const screens = board.screens.slice(0, 2).map((screen, index) => ({
    ...screen, width: 200, height: 260, viewportWidth: 400, x: 260 * index, y: 0,
  }));
  board = { ...board, screens, items: [], hotspots: [] };
}
if (smartGuides && !saved) {
  const screens = board.screens.map((screen, index) => ({
    ...screen, width: 200, height: 200, x: [0, 230, 480][index]!, y: 0,
  }));
  board = { ...board, screens, items: [], hotspots: [] };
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
  measureConstraintResize,
  measureGridTracks,
  measure: measureSample,
  contrast: contrastSample,
  audit: auditSample,
  svg: svgSample,
  componentPreview,
  publishScreenToolsBoard: (snapshot: CanvasSnapshot) => {
    board = snapshot;
    listeners.forEach(listener => listener(board));
  },
  saveScreenToolsBoard: (snapshot: CanvasSnapshot) => localStorage.setItem(screenToolsKey, JSON.stringify(snapshot)),
  revision: () => board.revision,
  zoom: () => zoom,
  fit: () => layoutRef.current?.fit(),
  changeZoom: (to: number) => layoutRef.current?.zoom({ to }),
  vector: () => board.items.find(row => row.kind === 'vector'),
  screen: (id: string) => board.screens.find(row => row.id === id),
  hasEditTools,
} });

function sampleScreenText(html: string): string | undefined {
  // Render the saved heading as inert React text.
  return new DOMParser().parseFromString(html, 'text/html').querySelector('h1')?.textContent ?? undefined;
}

const editor = <BoardCanvas layoutRef={layoutRef} fixedScreenSize={narrow} autoFit={!vectorMode}
  board={board} mode="editable" store={store} scene={scene} onSelection={ids => { selection = ids; }}
  documents={{
    resolveDocument: ({ screen }) => screen.html,
    renderScreen: ({ screen }) => <article className="sample-card" data-screen-card={screen.id}>
      <h2>{screen.title}</h2>
      {params.has('screen-tools') && <p>{sampleScreenText(screen.html)}</p>}
    </article>,
  }}
/>;

const root = createRoot(document.querySelector('#root')!);
root.render(rulers ? <RulersFixture /> : params.has('prototype') ? <PrototypeFixture />
  : params.has('inspect') ? <InspectionFixture />
  : params.has('component-panel') ? <ComponentFixture />
  : params.has('layout-panel') ? <LayoutFixture />
  : params.has('lint') ? <LintFixture />
  : params.has('drawing') ? <DrawingExportFixture /> : narrow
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


const inspectLabels: InspectPanelProps['labels'] = {
  title: 'Inspect element', emptySelection: 'Select an element', pending: 'Reading selection',
  failure: 'Inspection failed', retry: 'Retry', ancestry: 'Element path',
  incompleteAncestry: 'Path may be incomplete', authoredCss: 'Authored CSS',
  noDeclarations: 'No inline declarations', computedCss: 'Computed CSS',
  box: 'Box model', measurementsUnavailable: 'Measurements unavailable',
  tokenReferences: 'Token references', unresolvedToken: 'Unresolved', tokenMatches: 'Probable token matches',
  component: 'Component', override: 'Text override', emptyValue: 'Empty string',
  bounds: { x: 'X', y: 'Y', width: 'Width', height: 'Height' },
  sides: { top: 'Top', right: 'Right', bottom: 'Bottom', left: 'Left' },
  layers: { margin: 'Margin', border: 'Border', padding: 'Padding' },
};

function RulersFixture() {
  const [showRulers, onShowRulersChange] = useState(false);
  const [snapshot, setSnapshot] = useState(board);
  const screen = snapshot.screens[0]!;
  const setGuides: GuidesPanelProps['setGuides'] = input => new Promise(resolve => {
    // The test executes the real authorized command in Node and returns its stored snapshot.
    Object.assign(window, { guideInput: input, finishGuides: (next: CanvasSnapshot) => {
      board = next;
      setSnapshot(next);
      for (const listener of listeners) listener(next);
      resolve({ revision: next.revision });
    } });
  });
  return <>
    <BoardCanvas layoutRef={layoutRef} board={snapshot} mode="editable" store={store}
      scene={scene} showRulers={showRulers} documents={{ resolveDocument: ({ screen }) => screen.html }} />
    <aside style={{ position: 'absolute', zIndex: 5, right: 0, top: 0, background: 'white' }}>
      <GuidesPanel selection={{ boardId: snapshot.id, screenId: screen.id, expectedRevision: snapshot.revision,
        guides: screen.guides ?? [] }}
        showRulers={showRulers} onShowRulersChange={onShowRulersChange} setGuides={setGuides}
        labels={{ title: 'Guides', rulers: 'Rulers', axis: 'Axis', x: 'X', y: 'Y', position: 'Position',
          color: 'Color', add: 'Add', remove: 'Remove', save: 'Save', pending: 'Saving', failure: 'Could not save' }} />
    </aside>
  </>;
}

const componentHtml = { elements: () => [], analyze: createSourceAnalysis() };

function ComponentFixture() {
  const [snapshot, setSnapshot] = useState(board);
  const execute: ComponentPanelProps['execute'] = command => new Promise(resolve => {
    // Route through the test runner's authorized ToolExecutor before publishing a saved snapshot.
    Object.assign(window, { componentCommand: command, finishComponent: (next: CanvasSnapshot) => {
      setSnapshot(next);
      resolve({ revision: next.revision });
    } });
  });
  Object.assign(window, { publishComponent: setSnapshot });
  return <ComponentPanel board={snapshot} selection={{ screenId: 'demo', handle: 'card' }} html={componentHtml}
    execute={execute} onSaved={() => {}} labels={{
      title: 'Component', emptySelection: 'Select an element', unbound: 'No linked component',
      variant: 'Variant', base: 'Base', unavailableCombination: 'Unavailable combination',
      explicit: 'Explicit', inherited: 'Inherited', true: 'True', false: 'False',
      apply: 'Apply', detach: 'Detach', reset: 'Reset', saving: 'Saving', writeFailure: 'Could not save',
    }} />;
}

function InspectionFixture() {
  const [handle, select] = useState('summary');
  return <>
    <button type="button" onClick={() => select('detail')}>Select detail</button>
    <button type="button" onClick={() => select('measured')}>Select measured</button>
    <InspectPanel selection={{ boardId: 'fixture', screenId: 'schedule', handle, revision: 7 }}
      labels={inspectLabels} inspect={readInspection}
      formatColour={value => `Formatted ${value}`}
    />
  </>;
}

const readInspection: InspectPanelProps['inspect'] = ({ screenId, handle }, { signal }) => {
  const result: CanvasScreenInspection = {
    screenId, handle, revision: 7, ancestors: ['page'], ancestryComplete: true,
    measurementCoverage: 'unbound',
    declarations: [
      { property: 'color', value: handle === 'summary' ? 'red' : 'var(--ink)', important: false },
      { property: 'color', value: 'var(--missing)', important: true },
    ],
    references: [{ property: 'color', name: '--ink', value: '#123456' }, { property: 'color', name: '--missing' }],
    matches: [{ property: 'color', name: '--accent', type: 'color', value: '#123456' }],
    instance: { screenId, handle, componentId: 'event', props: { badge: false, title: '<detail>' } },
  };
  // Ignore cancellation deliberately so the browser test can deliver the stale reply.
  if (handle === 'summary') return new Promise(resolve => {
    Object.assign(window, { finishStaleInspection: () => {
      resolve(result);
      return signal.aborted;
    } });
  });
  if (handle === 'measured') return Promise.resolve({
    ...result, measurementCoverage: 'computed', computed: {
      handle, box: { x: 1, y: 2, width: 100, height: 40 },
      styles: { 'padding-left': '3px', 'border-top-width': '1px', 'margin-right': '6px', color: 'rgb(18, 52, 86)' },
    },
  });
  return Promise.resolve(result);
};

const lintLabels: LintPanelProps['labels'] = {
  title: 'Screen lint', emptyScope: 'Choose a board', pending: 'Checking screens',
  failure: 'Lint failed', retry: 'Retry lint', noFindings: 'No findings', truncated: 'More findings omitted',
  source: { full: 'Full source', handled: 'Handled source only', unsafe: 'Source checks limited by unsafe markup' },
  coverageUnavailable: 'Coverage unavailable', contrastSkipped: 'Contrast skipped', auditSkipped: 'Audit skipped',
  severity: { warning: 'Warning', error: 'Error' },
  jump: handle => `Select ${handle}`, jumpUnavailable: 'Element selection unavailable',
};

const lintResult: CanvasScreenLint = {
  revision: 7, truncated: false,
  coverage: [
    { screenId: 'schedule', source: 'full', contrast: false, audit: false },
    { screenId: 'detail', source: 'handled', contrast: true, audit: false },
  ],
  findings: [
    { screenId: 'schedule', handle: 'summary', code: 'canvas.lint.missing-name', severity: 'warning', message: 'Name the summary button.' },
    { screenId: 'detail', handle: 'summary', code: 'canvas.lint.duplicate-handle', severity: 'error', message: 'The summary handle is duplicated.' },
  ],
};

function LintFixture() {
  const [revision, setRevision] = useState(7);
  const [selected, setSelected] = useState('');
  return <>
    <button type="button" onClick={() => setRevision(current => current + 1)}>Advance revision</button>
    <output aria-label="Selected element">{selected}</output>
    <LintPanel scope={{ boardId: 'fixture', revision }} labels={lintLabels}
      lint={readLint} screenLabel={id => id === 'schedule' ? 'Schedule' : 'Session detail'}
      canJump={() => true} onJump={({ screenId, handle }) => setSelected(`${screenId}/${handle}`)}
    />
  </>;
}

let lintReads = 0;
const readLint: LintPanelProps['lint'] = (_input, { signal }) => {
  const revision = 7 + lintReads++;
  // Keep the intermediate read pending and allow it to resolve after a new revision wins.
  if (revision === 8) return new Promise(resolve => {
    Object.assign(window, { finishStaleLint: () => {
      resolve({ ...lintResult, revision });
      return signal.aborted;
    } });
  });
  return Promise.resolve(revision === 7 ? lintResult : { ...lintResult, revision, findings: [] });
};

const layoutLabels: LayoutPanelProps['labels'] = {
  title: 'Layout', emptySelection: 'Select an element', reading: 'Reading layout', saving: 'Saving layout',
  readFailure: 'Layout read failed', writeFailure: 'Layout change conflicted', retry: 'Retry layout',
  apply: 'Apply layout', container: 'Container mode', child: 'Child sizing', direction: 'Direction',
  wrap: 'Wrap', align: 'Align', justify: 'Justify', authored: 'Authored layout', measurements: 'Measured box',
  measurementsUnavailable: 'Box unavailable',
  choices: { unchanged: 'Unchanged', none: 'Block', stack: 'Stack', grid: 'Grid', hug: 'Hug', fill: 'Fill',
    fixed: 'Fixed', row: 'Row', column: 'Column', stretch: 'Stretch', start: 'Start', center: 'Center',
    end: 'End', 'space-between': 'Space between' },
  fields: { columns: 'Columns', rows: 'Rows', gap: 'Gap', padding: 'Padding', x: 'X', y: 'Y', width: 'Width', height: 'Height' },
};

const layoutWrites: Parameters<LayoutPanelProps['setLayout']>[0][] = [];
let layoutRevision = 7;

const readPanelLayout: LayoutPanelProps['readLayout'] = async ({ handle }) => ({
  revision: layoutRevision, measurementCoverage: 'computed',
  entries: [{ handle: handle!, mode: 'stack', sizing: 'unknown', position: 'static', declarations: [],
    box: { x: 0, y: 0, width: layoutRevision === 7 ? 100 : 240, height: 40 } }],
});

const writePanelLayout: LayoutPanelProps['setLayout'] = async input => {
  layoutWrites.push(input);
  // Simulate a concurrent save after the first successful edit.
  if (layoutWrites.length > 1) throw new Error('Board fixture changed. Read its revision again. Details: canvas.revision.stale');
  return { revision: ++layoutRevision };
};

function LayoutFixture() {
  const [revision, setRevision] = useState(7);
  Object.assign(window, { layoutWrites });
  return <LayoutPanel selection={{ boardId: 'fixture', screenId: 'schedule', handle: 'summary', revision }}
    labels={layoutLabels} readLayout={readPanelLayout} setLayout={writePanelLayout}
    onSaved={result => setRevision(result.revision)}
  />;
}

function PrototypeFixture() {
  const motion = params.get('transition');
  const timing = { durationMs: 400, easing: 'linear' } as const;
  const smart = motion === 'smart';
  const variant = params.get('matches');
  const regions = (destination: boolean) => {
    const count = variant === 'ninth' ? 9 : variant === 'overlap' ? 2 : 1;
    return Array.from({ length: count }, (_, index) => {
      const x = (destination ? 400 : 40) + (variant === 'overlap' ? index * 4 : index * 30);
      const y = destination ? 280 : 250;
      return `<input aria-label="Inert region" data-agent-element="Shared ${index} [region]"
        style="box-sizing:border-box;position:absolute;left:${x}px;top:${y}px;width:24px;height:24px;background:red">
        ${index === 0 && destination ? '<span data-agent-element="shared 0 [region]"></span>' : ''}`;
    }).join('');
  };
  const transition = smart ? { ...timing, kind: 'smart' } as const
    : motion === 'dissolve' ? { ...timing, kind: 'dissolve' } as const
    : motion ? { ...timing, kind: 'push', direction: 'left' } as const : undefined;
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
        <a href="/hostile-navigation" target="_top" download style="position:absolute;left:300px;top:20px">Download</a>${smart ? regions(false) : ''}` },
      { ...frame, viewportWidth: smart ? 800 : frame.viewportWidth, id: 'second', title: 'Second screen',
        html: `<button data-agent-element="Open overlay" style="margin:30px">Open</button>${smart ? regions(true) : ''}` },
      { ...frame, id: 'overlay', title: 'Details overlay', html: '<button data-agent-element="Close details">Close details</button>' },
    ],
    hotspots: [
      { id: 'outer', screenId: 'start', handle: 'Outer', action: 'back' },
      { id: 'next', screenId: 'start', handle: 'Next screen', action: 'navigate', targetId: 'second', ...(transition && { transition }) },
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
