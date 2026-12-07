import type { CanvasSignal, BoardStorePort } from '../ports.js';
import type { CanvasSqlKernel } from './kernel.js';
import type { CanvasSqlSchema } from './index.js';

type Db = CanvasSqlKernel<CanvasSqlSchema>;
type Thumbnail = Parameters<NonNullable<BoardStorePort['saveThumbnail']>>[0];

export function boardLock({ boardId }: { readonly boardId: string }): string {
  return `canvas-board:${boardId}`;
}

export async function currentThumbnail({ db, boardId, screenId }: {
  db: Db; boardId: string; screenId: string;
}): Promise<string | undefined> {
  const row = await db.run(query => query.selectFrom('canvas_thumbnails')
    .innerJoin('canvas_boards', 'canvas_boards.id', 'canvas_thumbnails.board_id')
    .where('canvas_thumbnails.board_id', '=', boardId).where('screen_id', '=', screenId)
    .whereRef('canvas_thumbnails.revision', '=', 'canvas_boards.revision').select('ref').executeTakeFirst());
  return row?.ref;
}

async function writeThumbnail({ db, thumbnail }: { db: Db; thumbnail: Thumbnail }): Promise<void> {
  const { boardId, screenId, expectedRevision, ref } = thumbnail;
  const row = { board_id: boardId, screen_id: screenId, revision: expectedRevision, ref };
  await db.run(query => query.insertInto('canvas_thumbnails').values(row)
    .onConflict(conflict => conflict.columns(['board_id', 'screen_id']).doUpdateSet({ revision: expectedRevision, ref }))
    .execute());
}

export async function persistThumbnail({ db, thumbnail, read, signal }: {
  db: Db; thumbnail: Thumbnail; read: BoardStorePort['read']; signal?: CanvasSignal | undefined;
}): Promise<boolean> {
  signal?.throwIfAborted();
  return db.transaction(async () => {
    const { boardId, expectedRevision, screenId } = thumbnail;
    // Derivative assets are written at the current revision but never advance the board.
    await db.lockKey(boardLock({ boardId }));
    const board = await read({ boardId });
    if (board?.revision !== expectedRevision || !board.screens.some(screen => screen.id === screenId)) return false;
    signal?.throwIfAborted();
    await writeThumbnail({ db, thumbnail });
    signal?.throwIfAborted();
    return true;
  });
}
