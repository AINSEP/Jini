/** Create and update validation for the SQLite media task store. */
import type {
  MediaTask,
  MediaTaskCreateInput,
  MediaTaskError,
  MediaTaskPatch,
  MediaTaskStatus,
} from './task-store.js';

// CR-013: `assertValidStatus` alone only proves enum membership, not that a
// transition is legal — it allowed e.g. `done` -> `running`. This is the
// actual lifecycle graph the store's own docs claim
// (queued -> running -> done|failed|interrupted); same-state is included so
// a caller can `update()` progress/file without also having to re-derive the
// current status, but nothing can leave a terminal state once reached.
const ALLOWED_TRANSITIONS: Readonly<Record<MediaTaskStatus, ReadonlySet<MediaTaskStatus>>> = {
  // `queued` may go straight to a terminal state too (a caller isn't
  // required to make a separate "now running" update before finishing).
  queued: new Set(['queued', 'running', 'done', 'failed', 'interrupted']),
  running: new Set(['running', 'done', 'failed', 'interrupted']),
  done: new Set(['done']),
  failed: new Set(['failed']),
  interrupted: new Set(['interrupted']),
};

const VALID_STATUSES: ReadonlySet<string> = new Set(Object.keys(ALLOWED_TRANSITIONS));

function assertValidStatus(status: MediaTaskStatus): void {
  if (!VALID_STATUSES.has(status)) {
    throw new RangeError(`Invalid media task status: "${status}"`);
  }
}

function snapshotFile(file: unknown): unknown | null {
  return file == null ? null : structuredClone(file);
}

function snapshotError(error: MediaTaskError | null | undefined): MediaTaskError | null {
  return error == null ? null : { ...error };
}

/**
 * `surface`/`model` are conditionally spread — this package's
 * `exactOptionalPropertyTypes: true` tsconfig rejects assigning `undefined`
 * to an optional field, so a task without a `surface`/`model` has no key at
 * all, not a key set to `undefined`.
 */
function labelFields(surface: string | undefined, model: string | undefined): Pick<MediaTask, 'surface' | 'model'> {
  return {
    ...(surface !== undefined ? { surface } : {}),
    ...(model !== undefined ? { model } : {}),
  };
}

/** Builds the stored row for `create()`; the caller checks for a duplicate id first. */
export function buildNewTask({ input, now }: { input: MediaTaskCreateInput; now: number }, _optional: Record<string, never> = {}): MediaTask {
  const status = input.status ?? 'queued';
  assertValidStatus(status);
  return {
    id: input.id,
    ownerRef: input.ownerRef,
    status,
    progress: input.progress ? [...input.progress] : [],
    file: snapshotFile(input.file),
    error: snapshotError(input.error),
    startedAt: input.startedAt ?? now,
    endedAt: null,
    createdAt: now,
    updatedAt: now,
    ...labelFields(input.surface, input.model),
  };
}

/** A key present in the patch (even as `null`/`undefined`) replaces the stored value; an absent key keeps it. */
function patchedLabels(existing: MediaTask, patch: MediaTaskPatch): Pick<MediaTask, 'surface' | 'model'> {
  const surface = 'surface' in patch ? (patch.surface ?? undefined) : existing.surface;
  const model = 'model' in patch ? (patch.model ?? undefined) : existing.model;
  return labelFields(surface, model);
}

function patchedPayload(existing: MediaTask, patch: MediaTaskPatch): Pick<MediaTask, 'progress' | 'file' | 'error' | 'endedAt'> {
  return {
    progress: patch.progress ? [...patch.progress] : existing.progress,
    file: 'file' in patch ? snapshotFile(patch.file) : existing.file,
    error: 'error' in patch ? snapshotError(patch.error) : existing.error,
    endedAt: 'endedAt' in patch ? (patch.endedAt ?? null) : existing.endedAt,
  };
}

/** Validates `patch` against `existing` (status enum, then transition graph) and returns the next stored row. */
export function applyTaskPatch({ existing, patch, now }: { existing: MediaTask; patch: MediaTaskPatch; now: number }, _optional: Record<string, never> = {}): MediaTask {
  const status = patch.status ?? existing.status;
  assertValidStatus(status);
  // CR-013: enum membership alone doesn't prove the transition is legal
  // (e.g. `done` -> `running`) — check the actual lifecycle graph too.
  if (!ALLOWED_TRANSITIONS[existing.status].has(status)) {
    throw new RangeError(`Invalid media task transition: "${existing.status}" -> "${status}"`);
  }
  const payload = patchedPayload(existing, patch);
  return {
    id: existing.id,
    ownerRef: existing.ownerRef,
    status,
    progress: payload.progress,
    file: payload.file,
    error: payload.error,
    startedAt: existing.startedAt,
    endedAt: payload.endedAt,
    createdAt: existing.createdAt,
    updatedAt: now,
    ...patchedLabels(existing, patch),
  };
}
