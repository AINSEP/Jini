/**
 * @file Typed refusals for the Sync core, the host ports and the fixture.
 *
 * A scope or grant refusal is deliberately indistinguishable from a generic denial: a caller
 * must not learn whether another actor, target, app or environment exists. The one exception is
 * a revision conflict, which names the two revisions because the caller already holds the base.
 */

/** Machine code for malformed sync input, before any effect. */
export const SYNC_INPUT_INVALID = 'SYNC_INPUT_INVALID';

/** Machine code for an operation outside its authorized scope or grant epoch. */
export const SYNC_SCOPE_DENIED = 'SYNC_SCOPE_DENIED';

/** Machine code for a mutation id reused with a different payload. */
export const SYNC_MUTATION_CONFLICT = 'SYNC_MUTATION_CONFLICT';

/** Machine code for a write against a stale base revision. */
export const SYNC_REVISION_CONFLICT = 'SYNC_REVISION_CONFLICT';

/** Machine code for a cursor that expired or does not belong to the scope. */
export const SYNC_CURSOR_INVALID = 'SYNC_CURSOR_INVALID';

/** Machine code for a local or server commit that failed and rolled back. */
export const SYNC_COMMIT_FAILED = 'SYNC_COMMIT_FAILED';

/** Base class so a host can catch every sync refusal once. */
export class SyncError extends Error {
  readonly code: string;

  constructor(required: { code: string; message: string }, optional: ErrorOptions = {}) {
    super(required.message, optional);
    this.name = new.target.name;
    this.code = required.code;
  }
}

/** A value failed the module's own validation before any write. */
export class SyncInputError extends SyncError {
  constructor(required: { message: string }, optional: ErrorOptions = {}) {
    super({ code: SYNC_INPUT_INVALID, message: required.message }, optional);
  }
}

/** The operation's scope or grant epoch is not the currently authorized one; nothing was written. */
export class SyncScopeDeniedError extends SyncError {
  constructor(required: { message?: string } = {}, optional: ErrorOptions = {}) {
    super({
      code: SYNC_SCOPE_DENIED,
      message: required.message ?? 'The operation is outside the authorized sync scope or grant epoch.',
    }, optional);
  }
}

/** A mutation id was reused with a different payload; nothing was written. */
export class SyncMutationConflictError extends SyncError {
  readonly mutationId: string;

  constructor(required: { mutationId: string }, optional: ErrorOptions = {}) {
    super({
      code: SYNC_MUTATION_CONFLICT,
      message: `Mutation ${required.mutationId} was already dispatched with a different payload; it was not rewritten.`,
    }, optional);
    this.mutationId = required.mutationId;
  }
}

/** A write named a base revision the server no longer has; the pending edit is preserved. */
export class SyncRevisionConflictError extends SyncError {
  readonly id: string;
  readonly baseRevision: number;
  readonly currentRevision: number;

  constructor(required: { id: string; baseRevision: number; currentRevision: number }, optional: ErrorOptions = {}) {
    super({
      code: SYNC_REVISION_CONFLICT,
      message: `Record ${required.id} is at revision ${required.currentRevision}, not the base ${required.baseRevision}.`,
    }, optional);
    this.id = required.id;
    this.baseRevision = required.baseRevision;
    this.currentRevision = required.currentRevision;
  }
}

/** A pull cursor expired or belongs to another scope; the client must resnapshot. */
export class SyncCursorError extends SyncError {
  readonly cursor: string;

  constructor(required: { cursor: string; message?: string }, optional: ErrorOptions = {}) {
    super({
      code: SYNC_CURSOR_INVALID,
      message: required.message ?? `Cursor ${required.cursor} is not resumable in this sync scope.`,
    }, optional);
    this.cursor = required.cursor;
  }
}

/** A commit threw partway; the adapter guarantees nothing from it is visible. */
export class SyncCommitError extends SyncError {
  constructor(required: { message: string; cause?: unknown }, optional: ErrorOptions = {}) {
    super({ code: SYNC_COMMIT_FAILED, message: required.message }, { ...optional, cause: required.cause });
  }
}
