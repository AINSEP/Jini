import type { CanvasCheckpoint, CanvasSnapshot } from '../contracts.js';
import type { CanvasCommit, CanvasStore } from '../ports.js';
import { commitCheckpointId, copyCanvasValue, nextCheckpoint, turnCheckpointId, validCommit } from '../store-records.js';

interface BoardRecord {
  snapshot: CanvasSnapshot;
  readonly history: Map<string, CanvasCheckpoint>;
}

function commitRecord({ record, commit }: { record: BoardRecord | undefined; commit: CanvasCommit }): boolean {
  if (!record || record.snapshot.revision !== commit.expectedRevision) return false;
  if (!validCommit(commit)) return false;
  const id = commitCheckpointId(commit);
  const previous = record.history.get(id);
  if (previous && previous.status !== 'in-progress') return false;
  const checkpoint = copyCanvasValue(nextCheckpoint({ commit, before: record.snapshot, previous }));
  record.snapshot = checkpoint.after;
  record.history.set(id, checkpoint);
  return true;
}

export function createMemoryCanvasStore({ boards }: { readonly boards: readonly CanvasSnapshot[] }): CanvasStore {
  const records = new Map(boards.map(board => [board.id, { snapshot: copyCanvasValue(board), history: new Map<string, CanvasCheckpoint>() }]));
  return {
    async read({ boardId }) {
      const record = records.get(boardId);
      return record && copyCanvasValue(record.snapshot);
    },
    async checkpoints({ boardId }) {
      const history = [...(records.get(boardId)?.history.values() ?? [])];
      return copyCanvasValue(history.sort((left, right) => left.after.revision - right.after.revision));
    },
    async commit(commit, { signal } = {}) {
      signal?.throwIfAborted();
      return commitRecord({ record: records.get(commit.boardId), commit });
    },
    async finishTurn(turn) {
      const history = records.get(turn.boardId)?.history;
      const id = turnCheckpointId(turn);
      const checkpoint = history?.get(id);
      if (checkpoint?.status === 'in-progress') history?.set(id, { ...checkpoint, status: turn.status });
    },
  };
}
