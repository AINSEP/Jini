import { Excalidraw, MainMenu } from '@excalidraw/excalidraw';
import { useCallback, useRef, useState, type ComponentProps, type ReactElement } from 'react';
import type { BoardSceneController, BoardSceneElement, BoardScenePort } from '../../board/ports.js';
import { sceneId } from '../../board-visual-links.js';
import { boardElements, boardViewport, fromBoardElements, replaceBoardElements } from './board-scene.js';
import type { BinaryFiles, ExcalidrawImperativeAPI, OrderedExcalidrawElement } from './types.js';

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

function registerController({ api, items, onConnect }: {
  api: ExcalidrawImperativeAPI;
  items: { current: ReadonlyMap<string, BoardSceneElement> };
  onConnect: (controller: BoardSceneController) => void;
}): void {
  onConnect({
    replaceScene: ({ scene }) => {
      items.current = new Map(scene.map(row => [row.id, row]));
      replaceBoardElements({ api, scene });
    },
    fit: ({ scene }) => api.scrollToContent(boardElements(scene), { fitToContent: true, viewportZoomFactor: 0.8 }),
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

function ExcalidrawBoard({ boardId, initialScene, mode, onConnect, onChange, renderItem, filePort }: SurfaceProps & { filePort?: ExcalidrawBoardFilesPort | undefined }): ReactElement {
  const items = useRef<ReadonlyMap<string, BoardSceneElement>>(new Map(initialScene.map(row => [row.id, row])));
  const [initialData] = useState(() => ({ elements: boardElements(initialScene), files: filePort?.read({ boardId }) ?? {} }));
  const previousFiles = useRef(Object.keys(initialData.files).sort().join(','));
  const [api, setApi] = useState<ExcalidrawImperativeAPI | null>(null);
  const connect = useCallback((next: ExcalidrawImperativeAPI) => {
    setApi(next);
    registerController({ api: next, items, onConnect });
  }, [onConnect]);
  const publishChange: NonNullable<ComponentProps<typeof Excalidraw>['onChange']> = (elements, state, files) => {
    publishFiles({ mode, files, port: filePort, boardId, previous: previousFiles });
    const scene = fromBoardElements({ elements, known: items.current });
    onChange({ scene, selectedIds: Object.keys(state.selectedElementIds).filter(id => state.selectedElementIds[id]), viewport: boardViewport(state) });
  };
  return <Excalidraw
    initialData={initialData} excalidrawAPI={connect} onChange={publishChange}
    onScrollChange={() => { if (api) publishChange(api.getSceneElements(), api.getAppState(), api.getFiles()); }}
    viewModeEnabled={mode !== 'editable'}
    validateEmbeddable={link => items.current.has(sceneId({ link }) ?? '')}
    onLinkOpen={(_element, event) => event.preventDefault()}
    renderEmbeddable={element => renderCard({ element: element as OrderedExcalidrawElement, items: items.current, renderItem })}
  >{boardMenu()}</Excalidraw>;
}

export function createExcalidrawBoardScene({ files }: { readonly files: ExcalidrawBoardFilesPort }): BoardScenePort {
  return { Surface: props => <ExcalidrawBoard {...props} filePort={files} /> };
}

export const excalidrawBoardScene: BoardScenePort = { Surface: ExcalidrawBoard };
