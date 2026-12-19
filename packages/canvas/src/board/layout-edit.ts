import type { CanvasDrawingElement, CanvasSnapshot } from '../contracts.js';
import type { BoardStorePort } from '../ports.js';
import type { BoardArrangement } from '../commands/board.js';
import type { BoardSceneElement } from './ports.js';

type Layout = Parameters<BoardStorePort['saveLayout']>[0];
type Sized = CanvasSnapshot['screens'][number] | CanvasSnapshot['items'][number];
const epsilon = 0.00001;

function resized({ prior, row }: { prior: Sized; row: BoardSceneElement }): Pick<BoardArrangement, 'scale' | 'width' | 'height'> {
  const current = prior.scale ?? 1;
  const across = row.width / prior.width;
  const down = row.height / prior.height;
  if (Math.abs(across - down) > epsilon || across < 0.2 || across > 4) {
    // Base dimensions exclude the existing scale, so a one-axis edit keeps the other axis.
    return { width: row.width / current, height: row.height / current };
  }
  return Math.abs(current - across) > epsilon ? { scale: across } : {};
}

function movement({ scene, board }: { scene: readonly BoardSceneElement[]; board: CanvasSnapshot }): readonly BoardArrangement[] {
  const positions = new Map([...board.screens, ...board.items].map(row => [row.id, row]));
  return scene.flatMap(row => {
    const prior = positions.get(row.id);
    if (!prior) return [];
    const size = resized({ prior, row });
    if (prior.x === row.x && prior.y === row.y && !Object.keys(size).length) return [];
    return [{ id: row.id, x: row.x, y: row.y, ...size }];
  });
}

function freeDrawing(scene: readonly BoardSceneElement[]): readonly CanvasDrawingElement[] {
  return scene.flatMap(row => row.drawing && !row.drawing.isDeleted ? [row.drawing] : []);
}

export function layoutEdit({ board, scene }: { board: CanvasSnapshot; scene: readonly BoardSceneElement[] }): Layout | undefined {
  const items = movement({ scene, board });
  const drawing = freeDrawing(scene);
  if (!items.length && JSON.stringify(drawing) === JSON.stringify(board.drawing)) return undefined;
  return { boardId: board.id, expectedRevision: board.revision, drawing, items };
}
