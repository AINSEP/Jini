import type { CanvasCheckpoint, CanvasSnapshot } from './contracts.js';
import type { CanvasCommit, CanvasTurn } from './ports.js';

export function copyCanvasValue<T>(value: T): T {
  // Ports persist JSON-shaped snapshots. Copy at the storage boundary to detach editor-owned JSON.
  return JSON.parse(JSON.stringify(value)) as T;
}

export function turnCheckpointId({ principal, run }: CanvasTurn): string {
  return JSON.stringify(['turn', principal.id, run.id]);
}

export function commitCheckpointId(commit: CanvasCommit): string {
  if (commit.restoreExecutionId === undefined) return turnCheckpointId(commit);
  return JSON.stringify(['restore', commit.principal.id, commit.restoreExecutionId]);
}

export function nextCheckpoint({ commit, before, previous }: {
  commit: CanvasCommit;
  before: CanvasSnapshot;
  previous?: CanvasCheckpoint | undefined;
}): CanvasCheckpoint {
  return {
    id: commitCheckpointId(commit),
    boardId: commit.boardId,
    runId: commit.run.id,
    principalId: commit.principal.id,
    status: commit.restoreExecutionId === undefined ? 'in-progress' : 'restore',
    before: previous?.before ?? before,
    after: commit.next,
  };
}

export function validCommit({ boardId, expectedRevision, next }: CanvasCommit): boolean {
  return Number.isSafeInteger(next.revision) && next.id === boardId && next.revision === expectedRevision + 1;
}
