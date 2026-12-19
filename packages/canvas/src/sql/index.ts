import type { CanvasSqlKernel } from './kernel.js';
import type { CanvasCheckpoint, CanvasCheckpointStatus, CanvasSnapshot } from '../contracts.js';
import type { BoardStorePort, CanvasCommit, CanvasSignal, CanvasStore, CanvasTurn } from '../ports.js';
import { commitCheckpointId, nextCheckpoint, turnCheckpointId, validCommit } from '../store-records.js';

import { boardLock, currentThumbnail, persistThumbnail } from './thumbnails.js';

export { canvasMigrations } from './migrations.js';

export type CanvasSqlSchema = {
  canvas_boards: { id: string; revision: number; snapshot_json: string };
  canvas_thumbnails: { board_id: string; screen_id: string; revision: number; ref: string; render_signature: string | null };
  canvas_checkpoints: {
    board_id: string; checkpoint_id: string; after_revision: number; status: CanvasCheckpointStatus; record_json: string;
  };
};

export interface SqlCanvasStore extends CanvasStore {
  /** Initializes a host-owned board without overwriting existing data. */
  insertBoard(required: { readonly board: CanvasSnapshot }): Promise<boolean>;
}

interface SqlContext { db: CanvasSqlKernel<CanvasSqlSchema>; boardId: string }

async function snapshot({ db, boardId }: SqlContext): Promise<CanvasSnapshot | undefined> {
  const row = await db.run(query => query.selectFrom('canvas_boards').select('snapshot_json').where('id', '=', boardId).executeTakeFirst());
  return row && (JSON.parse(row.snapshot_json) as CanvasSnapshot);
}

async function lookup({ db, boardId, checkpointId }: SqlContext & { checkpointId: string }): Promise<CanvasCheckpoint | undefined> {
  const row = await db.run(query => query.selectFrom('canvas_checkpoints').select(['record_json', 'status'])
    .where('board_id', '=', boardId).where('checkpoint_id', '=', checkpointId).executeTakeFirst());
  return row && { ...JSON.parse(row.record_json) as CanvasCheckpoint, status: row.status };
}

async function saveCheckpoint({ db, checkpoint }: { db: CanvasSqlKernel<CanvasSqlSchema>; checkpoint: CanvasCheckpoint }): Promise<void> {
  const row = {
    board_id: checkpoint.boardId, checkpoint_id: checkpoint.id, after_revision: checkpoint.after.revision,
    status: checkpoint.status, record_json: JSON.stringify(checkpoint),
  };
  await db.run(query => query.insertInto('canvas_checkpoints').values(row)
    .onConflict(conflict => conflict.columns(['board_id', 'checkpoint_id']).doUpdateSet({
      after_revision: row.after_revision, record_json: row.record_json,
    })).execute());
}

async function commitBoard({ db, commit, signal }: {
  db: CanvasSqlKernel<CanvasSqlSchema>; commit: CanvasCommit; signal?: CanvasSignal;
}): Promise<boolean> {
  signal?.throwIfAborted();
  if (!validCommit(commit)) return false;
  const { boardId, expectedRevision, next } = commit;
  return db.transaction(async () => {
    // Finalization takes the same board lock, so a completed checkpoint is never reopened.
    await db.lockKey(boardLock({ boardId }));
    signal?.throwIfAborted();
    const before = await snapshot({ db, boardId });
    if (before?.revision !== expectedRevision) return false;
    const previous = await lookup({ db, boardId, checkpointId: commitCheckpointId(commit) });
    if (previous && previous.status !== 'in-progress') return false;
    const updated = await db.run(query => query.updateTable('canvas_boards').set({ revision: next.revision, snapshot_json: JSON.stringify(next) })
      .where('id', '=', boardId).where('revision', '=', expectedRevision).returning('id').executeTakeFirst());
    if (!updated) return false;
    await saveCheckpoint({ db, checkpoint: nextCheckpoint({ commit, before, previous }) });
    // Throwing here rolls back both writes if cancellation arrived during I/O.
    signal?.throwIfAborted();
    return true;
  });
}

async function list({ db, boardId }: SqlContext): Promise<readonly CanvasCheckpoint[]> {
  const rows = await db.run(query => query.selectFrom('canvas_checkpoints').select(['record_json', 'status'])
    .where('board_id', '=', boardId).orderBy('after_revision', 'asc').execute());
  return rows.map(row => ({ ...JSON.parse(row.record_json) as CanvasCheckpoint, status: row.status }));
}

async function finish({ db, turn }: { db: CanvasSqlKernel<CanvasSqlSchema>; turn: CanvasTurn & {
  status: Exclude<CanvasCheckpointStatus, 'in-progress' | 'restore'>;
} }): Promise<void> {
  await db.transaction(async () => {
    await db.lockKey(boardLock(turn));
    await db.run(query => query.updateTable('canvas_checkpoints').set({ status: turn.status })
      .where('board_id', '=', turn.boardId).where('checkpoint_id', '=', turnCheckpointId(turn))
      .where('status', '=', 'in-progress').execute());
  });
}

export function createSqlCanvasStore({ db }: { readonly db: CanvasSqlKernel<CanvasSqlSchema> }): SqlCanvasStore {
  return {
    async insertBoard({ board }) {
      const row = await db.run(query => query.insertInto('canvas_boards')
        .values({ id: board.id, revision: board.revision, snapshot_json: JSON.stringify(board) })
        .onConflict(conflict => conflict.column('id').doNothing()).returning('id').executeTakeFirst());
      return row !== undefined;
    },
    read: ({ boardId }) => snapshot({ db, boardId }),
    checkpoints: ({ boardId }) => list({ db, boardId }),
    commit: (commit, { signal } = {}) => commitBoard({ db, commit, ...(signal ? { signal } : {}) }),
    finishTurn: turn => finish({ db, turn }),
  };
}


export interface SqlBoardStore extends BoardStorePort {
  saveThumbnail: NonNullable<BoardStorePort['saveThumbnail']>;
  readThumbnail(required: { readonly boardId: string; readonly screenId: string }): Promise<string | undefined>;
}

export interface SqlBoardStoreDependencies {
  readonly db: CanvasSqlKernel<CanvasSqlSchema>;
  readonly subscribe: BoardStorePort['subscribe'];
  readonly executeLayout: (required: {
    readonly toolId: 'design.board.saveLayout';
    readonly input: Parameters<BoardStorePort['saveLayout']>[0];
  }, optional?: { readonly signal?: CanvasSignal }) => Promise<{ readonly status: string }>;
}

/** Bind SQL reads and derivative thumbnail storage without creating an alternate layout write path. */
export function createSqlBoardStore({ db, executeLayout, subscribe }: SqlBoardStoreDependencies): SqlBoardStore {
  const { read } = createSqlCanvasStore({ db });
  return {
    read,
    subscribe,
    async saveLayout(input, options = {}) {
      const result = await executeLayout({ toolId: 'design.board.saveLayout', input }, options);
      return result.status === 'completed';
    },
    saveThumbnail: (thumbnail, { signal } = {}) => persistThumbnail({ db, thumbnail, read, signal }),
    readThumbnail: ({ boardId, screenId }) => currentThumbnail({ db, boardId, screenId }),
  };
}
