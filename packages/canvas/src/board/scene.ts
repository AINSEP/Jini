import type { CanvasDrawingElement, CanvasScreen, CanvasSnapshot } from '../contracts.js';
import type { BoardPlacement, BoardSceneElement, BoardViewport } from './ports.js';

export { sceneId, sceneLink } from '../board-visual-links.js';

function screenElement(screen: CanvasScreen): BoardSceneElement {
  const scale = screen.scale ?? 1;
  return { id: screen.id, kind: 'screen', x: screen.x, y: screen.y, width: screen.width * scale, height: screen.height * scale };
}

function drawingElement(drawing: CanvasDrawingElement): BoardSceneElement {
  const { id, x, y, width, height } = drawing;
  return { id, kind: 'drawing', x, y, width: typeof width === 'number' ? width : 0, height: typeof height === 'number' ? height : 0, drawing };
}

export function projectBoard({ board }: { board: CanvasSnapshot }): readonly BoardSceneElement[] {
  const items = board.items.map(({ scale = 1, ...item }) => ({ ...item, width: item.width * scale, height: item.height * scale }));
  return [...board.screens.map(screenElement), ...items, ...board.drawing.map(drawingElement)];
}

export function screenPlacement({ element, viewport }: { element: BoardSceneElement; viewport: BoardViewport }): BoardPlacement {
  const { zoom } = viewport;
  return { id: element.id, x: (element.x + viewport.x) * zoom, y: (element.y + viewport.y) * zoom, width: element.width * zoom, height: element.height * zoom, zoom };
}
