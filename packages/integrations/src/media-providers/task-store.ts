/** Async, owner-scoped media task storage contract. */

export type MediaTaskStatus = 'queued' | 'running' | 'done' | 'failed' | 'interrupted';

export interface MediaTaskError {
  readonly message: string;
  readonly status?: number;
  readonly code?: string;
}

/** One tracked media-generation task. `ownerRef` is an opaque host-supplied scoping key (e.g. a run id) — never an OD `projectId`. */
export interface MediaTask {
  readonly id: string;
  readonly ownerRef: string;
  readonly status: MediaTaskStatus;
  readonly surface?: string;
  readonly model?: string;
  readonly progress: readonly string[];
  readonly file: unknown | null;
  readonly error: MediaTaskError | null;
  readonly startedAt: number;
  readonly endedAt: number | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface MediaTaskCreateInput {
  readonly id: string;
  readonly ownerRef: string;
  readonly status?: MediaTaskStatus;
  readonly surface?: string;
  readonly model?: string;
  readonly progress?: readonly string[];
  readonly file?: unknown | null;
  readonly error?: MediaTaskError | null;
  readonly startedAt?: number;
}

export interface MediaTaskPatch {
  readonly status?: MediaTaskStatus;
  readonly surface?: string | null;
  readonly model?: string | null;
  readonly progress?: readonly string[];
  readonly file?: unknown | null;
  readonly error?: MediaTaskError | null;
  readonly endedAt?: number | null;
}

export interface MediaTaskListOptions {
  /** Include terminal (done/failed/interrupted) tasks. Defaults to `false` (in-flight only). */
  readonly includeTerminal?: boolean;
}

/**
 * A replayable, ownerRef-scoped store for async media-generation tasks.
 * Implemented by the SQLite adapter.
 */
export interface MediaTaskStore {
  create(input: MediaTaskCreateInput): Promise<MediaTask>;
  get(id: string): Promise<MediaTask | null>;
  /** Applies `patch` to an existing task and returns the updated row, or `null` if `id` is unknown. */
  update(id: string, patch: MediaTaskPatch): Promise<MediaTask | null>;
  listByOwner(ownerRef: string, options?: MediaTaskListOptions): Promise<MediaTask[]>;
  delete(id: string): Promise<void>;
}
