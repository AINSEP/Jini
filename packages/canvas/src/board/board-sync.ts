import type { CanvasSnapshot } from '../contracts.js';
import type { BoardCanvasProps, BoardMode, BoardSceneElement } from './ports.js';
import { createLayoutSync, type LayoutSync } from './layout-sync.js';

type SyncArgs = Pick<BoardCanvasProps, 'mode' | 'board' | 'store'> & {
  renderThumbnail?: BoardCanvasProps['renderThumbnail']; onConflict?: (() => void) | undefined;
};

export interface BoardSync extends LayoutSync {
  save(required: { scene: readonly BoardSceneElement[] }, optional?: { signal?: AbortSignal }): Promise<boolean>;
  thumbnail(required: { screenId: string }, optional?: { signal?: AbortSignal }): Promise<boolean>;
}

export function createBoardSync({ board: initial, mode, store, renderThumbnail, onConflict }: SyncArgs): BoardSync {
  let board = initial;
  const layout = createLayoutSync({ initial: { board, mode }, store, onConflict });
  return {
    ...layout,
    update(next) {
      board = next.board;
      layout.update(next);
    },
    async save({ scene }, options = {}) {
      return layout.stage({ scene }) && layout.flush(options);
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
