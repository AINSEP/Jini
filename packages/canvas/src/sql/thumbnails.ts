import type { CanvasSnapshot } from '../contracts.js';
import { thumbnailSignature } from '../thumbnail-signature.js';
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
    .select(['ref', 'render_signature', 'snapshot_json']).executeTakeFirst());
  if (!row?.render_signature) return undefined;
  const board = JSON.parse(row.snapshot_json) as CanvasSnapshot;
  const screen = board.screens.find(candidate => candidate.id === screenId);
  return screen && row.render_signature === thumbnailSignature({ screen, board }) ? row.ref : undefined;
}

async function writeThumbnail({ db, thumbnail, signature }: { db: Db; thumbnail: Thumbnail; signature: string }): Promise<void> {
  const { boardId, screenId, expectedRevision, ref } = thumbnail;
  const row = { board_id: boardId, screen_id: screenId, revision: expectedRevision, ref, render_signature: signature };
  await db.run(query => query.insertInto('canvas_thumbnails').values(row)
    .onConflict(conflict => conflict.columns(['board_id', 'screen_id']).doUpdateSet({ revision: expectedRevision, ref, render_signature: signature }))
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
    if (board?.revision !== expectedRevision) return false;
    const screen = board.screens.find(candidate => candidate.id === screenId);
    if (!screen) return false;
    signal?.throwIfAborted();
    await writeThumbnail({ db, thumbnail, signature: thumbnailSignature({ screen, board }) });
    signal?.throwIfAborted();
    return true;
  });
}
