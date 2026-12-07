import type { CanvasDrawingElement, CanvasPosition, CanvasSnapshot } from '../contracts.js';
import type { BoardStorePort } from '../ports.js';
import type { BoardArrangement } from '../commands/board.js';
import type { BoardCanvasProps, BoardMode, BoardSceneElement } from './ports.js';

type SyncArgs = Pick<BoardCanvasProps, 'mode' | 'board' | 'store'> & { renderThumbnail?: BoardCanvasProps['renderThumbnail'] };

export interface BoardSync {
  update(required: { board: CanvasSnapshot; mode: BoardMode }): void;
  save(required: { scene: readonly BoardSceneElement[] }, optional?: { signal?: AbortSignal }): Promise<boolean>;
  thumbnail(required: { screenId: string }, optional?: { signal?: AbortSignal }): Promise<boolean>;
}

function movement({ scene, board }: { scene: readonly BoardSceneElement[]; board: CanvasSnapshot }): readonly BoardArrangement[] {
  const positions = new Map([...board.screens, ...board.items].map(row => [row.id, row]));
  return scene.flatMap(row => {
    const prior = positions.get(row.id);
    if (!prior) return [];
    const scale = Math.min(4, Math.max(0.2, row.width / prior.width));
    if (!moved({ prior, x: row.x, y: row.y, scale })) return [];
    return [{ id: row.id, x: row.x, y: row.y, ...(scale === (prior.scale ?? 1) ? {} : { scale }) }];
  });
}

function moved({ prior, x, y, scale }: CanvasPosition & { prior: CanvasPosition; scale: number }): boolean {
  return x !== prior.x || y !== prior.y || Math.abs(scale - (prior.scale ?? 1)) > 0.00001;
}

function freeDrawing(scene: readonly BoardSceneElement[]): readonly CanvasDrawingElement[] {
  return scene.flatMap(row => row.drawing && !row.drawing.isDeleted ? [row.drawing] : []);
}

function layout({ board, scene }: { board: CanvasSnapshot; scene: readonly BoardSceneElement[] }): Parameters<BoardStorePort['saveLayout']>[0] | undefined {
  const items = movement({ scene, board });
  const drawing = freeDrawing(scene);
  if (!items.length && JSON.stringify(drawing) === JSON.stringify(board.drawing)) return undefined;
  return { boardId: board.id, expectedRevision: board.revision, drawing, items };
}

export function createBoardSync({ board: initial, mode: initialMode, store, renderThumbnail }: SyncArgs): BoardSync {
  let board = initial;
  let mode = initialMode;
  let pendingRevision: number | undefined;
  return {
    update: required => { board = required.board; mode = required.mode; },
    async save({ scene }, options = {}) {
      if (mode !== 'editable' || options.signal?.aborted || pendingRevision === board.revision) return false;
      const change = layout({ board, scene });
      if (!change) return false;
      pendingRevision = board.revision;
      try {
        return await store.saveLayout(change, options);
      } finally {
        if (pendingRevision === change.expectedRevision) pendingRevision = undefined;
      }
    },
    async thumbnail({ screenId }, options = {}) {
      if (!renderThumbnail || !store.saveThumbnail || options.signal?.aborted) return false;
      const pinned = board;
      if (!pinned.screens.some(screen => screen.id === screenId)) return false;
      const ref = await renderThumbnail({ board: pinned, screenId }, options);
      if (options.signal?.aborted || !sameRevision({ pinned, current: board })) return false;
      return store.saveThumbnail({ boardId: pinned.id, expectedRevision: pinned.revision, screenId, ref }, options);
    },
  };
}

function sameRevision({ pinned, current }: { pinned: CanvasSnapshot; current: CanvasSnapshot }): boolean {
  return pinned.id === current.id && pinned.revision === current.revision;
}
