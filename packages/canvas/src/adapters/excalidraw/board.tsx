import { Excalidraw, MainMenu } from '@excalidraw/excalidraw';
import { useCallback, useRef, useState, type ComponentProps, type ReactElement } from 'react';
import type { BoardSceneController, BoardSceneElement, BoardScenePort } from '../../board/ports.js';
import { zoomBoard } from './board-viewport.js';
import { sceneId } from './board-visual-links.js';
import { boardElements, boardViewport, fromBoardElements, nativeCardDrag, replaceBoardElements } from './board-scene.js';
import type { BinaryFiles, ExcalidrawImperativeAPI, ExcalidrawInitialDataState, OrderedExcalidrawElement } from './types.js';

type SurfaceProps = ComponentProps<BoardScenePort['Surface']>;
type Menus = ComponentProps<typeof Excalidraw>['children'];

export interface ExcalidrawBoardFilesPort {
  read(required: { readonly boardId: string }): BinaryFiles;
  /** Hand bytes to the host before its authorized layout write persists linked image elements. */
  stage(required: { readonly boardId: string; readonly files: BinaryFiles }): void;
}

function publishFiles({ mode, files, port, boardId, previous }: {
  mode: SurfaceProps['mode']; files: BinaryFiles; port?: ExcalidrawBoardFilesPort | undefined;
  boardId: string; previous: { current: string };
}): void {
  if (!port || mode !== 'editable') return;
  const ids = Object.keys(files).sort().join(',');
  if (ids === previous.current) return;
  previous.current = ids;
  port.stage({ boardId, files });
}

export interface ExcalidrawBoardOptions {
  readonly files?: ExcalidrawBoardFilesPort;
  readonly UIOptions?: ComponentProps<typeof Excalidraw>['UIOptions'];
  readonly initialAppState?: ExcalidrawInitialDataState['appState'];
  readonly minFitZoom?: number;
  readonly detectScroll?: boolean;
  /** Render managed cards as DOM projections over draggable link-free rectangles. */
  readonly overlayCards?: boolean;
}

function registerController({ api, items, onConnect, options }: {
  options: ExcalidrawBoardOptions;
  api: ExcalidrawImperativeAPI;
  items: { current: ReadonlyMap<string, BoardSceneElement> };
  onConnect: (controller: BoardSceneController) => void;
}): void {
  const overlay = options.overlayCards === true;
  const minimum = options.minFitZoom;
  const fit = minimum !== undefined && Number.isFinite(minimum) ? { minZoom: Math.min(1, Math.max(0.1, minimum)) } : {};
  onConnect({
    zoom: action => zoomBoard({ api, action }),
    refresh: () => api.refresh(),
    replaceScene: ({ scene }) => {
      items.current = new Map(scene.map(row => [row.id, row]));
      replaceBoardElements({ api, scene, overlay });
    },
    fit: ({ scene }) => api.scrollToContent(boardElements(scene, { overlay }), { fitToContent: true, viewportZoomFactor: 0.8, ...fit }),
  });
}

function boardMenu(): Menus {
  return <MainMenu>
    <MainMenu.DefaultItems.Export />
    <MainMenu.DefaultItems.SaveAsImage />
  </MainMenu>;
}

function renderCard({ element, items, renderItem }: {
  element: OrderedExcalidrawElement; items: ReadonlyMap<string, BoardSceneElement>; renderItem: SurfaceProps['renderItem'];
}): ReactElement | null {
  const item = items.get(element.id);
  return item ? <>{renderItem({ ...item, x: element.x, y: element.y, width: element.width, height: element.height })}</> : null;
}

const defaults: ExcalidrawBoardOptions = {};
type Overlay = { cards: readonly BoardSceneElement[]; view: ReturnType<typeof boardViewport> };

function cardOverlay({ cards, view, renderItem }: Overlay & Pick<SurfaceProps, 'renderItem'>): ReactElement {
  return <div style={{ position: 'absolute', inset: 0, overflow: 'hidden', pointerEvents: 'none' }}>
    {cards.map(card => <div key={card.id} style={{ position: 'absolute', width: card.width, height: card.height,
      left: (card.x + view.x) * view.zoom, top: (card.y + view.y) * view.zoom,
      transformOrigin: 'top left', transform: `scale(${view.zoom})` }}>{renderItem(card)}</div>)}
  </div>;
}

function ExcalidrawBoard({ boardId, initialScene, mode, onConnect, onChange, onCardDrag, renderItem, options = defaults }:
  SurfaceProps & { options?: ExcalidrawBoardOptions }): ReactElement {
  const { files: filePort, overlayCards = false, initialAppState } = options;
  const [overlay, setOverlay] = useState<Overlay | null>(null);
  const wasDragging = useRef(false);
  const items = useRef<ReadonlyMap<string, BoardSceneElement>>(new Map(initialScene.map(row => [row.id, row])));
  const [initialData] = useState(() => ({ elements: boardElements(initialScene, { overlay: overlayCards }),
    ...(initialAppState ? { appState: initialAppState } : {}), files: filePort?.read({ boardId }) ?? {} }));
  const previousFiles = useRef(Object.keys(initialData.files).sort().join(','));
  const [api, setApi] = useState<ExcalidrawImperativeAPI | null>(null);
  const connect = useCallback((next: ExcalidrawImperativeAPI) => {
    setApi(next);
    registerController({ api: next, items, onConnect, options });
  }, [onConnect, options]);
  const publishChange: NonNullable<ComponentProps<typeof Excalidraw>['onChange']> = (elements, state, files) => {
    publishFiles({ mode, files, port: filePort, boardId, previous: previousFiles });
    const scene = fromBoardElements({ elements, known: items.current });
    if (overlayCards) {
      const cards = scene.filter(row => row.kind === 'screen' || row.kind === 'note' || row.kind === 'image');
      const next = { cards, view: boardViewport(state) };
      setOverlay(old => JSON.stringify(old) === JSON.stringify(next) ? old : next);
    }
    const drag = mode === 'editable' ? nativeCardDrag(scene, state) : null;
    // Report native card moves and their end. Idle and drawing changes need no drag notification.
    if (drag || wasDragging.current) onCardDrag?.(drag);
    wasDragging.current = drag !== null;
    onChange({ scene, selectedIds: Object.keys(state.selectedElementIds).filter(id => state.selectedElementIds[id]), viewport: boardViewport(state) });
  };
  return <><Excalidraw
    {...(options.UIOptions ? { UIOptions: options.UIOptions } : {})}
    detectScroll={options.detectScroll ?? true}
    initialData={initialData} excalidrawAPI={connect} onChange={publishChange}
    onScrollChange={() => { if (api) publishChange(api.getSceneElements(), api.getAppState(), api.getFiles()); }}
    viewModeEnabled={mode !== 'editable'}
    validateEmbeddable={link => items.current.has(sceneId({ link }) ?? '')}
    onLinkOpen={(_element, event) => event.preventDefault()}
    renderEmbeddable={element => renderCard({ element: element as OrderedExcalidrawElement, items: items.current, renderItem })}
  >{boardMenu()}</Excalidraw>
    {overlay && cardOverlay({ ...overlay, renderItem })}
  </>;
}

export function createExcalidrawBoardScene(options: ExcalidrawBoardOptions = {}): BoardScenePort {
  return { Surface: props => <ExcalidrawBoard {...props} options={options} /> };
}

export const excalidrawBoardScene: BoardScenePort = { Surface: ExcalidrawBoard };
