/**
 * @module session
 *
 * `VibecodingSession` — the framework-free stateful object over
 * `./core`'s `EditTarget` + `EditHistory`. Everything else in `./react` (the hook, the tool
 * registrations, the presentational components) reads and drives an artifact through this seam
 * rather than touching `EditTarget`/`EditHistory` directly, for one reason: a tool call arrives
 * from the chat's execution path, not from a React event handler, so the thing tool handlers call
 * into cannot be React state — it has to be a plain, subscribable object a `useSyncExternalStore`
 * hook can also read. This module is React-free and exported with the tools from `./session`.
 *
 * ## Why part content is cached rather than re-read on every render
 *
 * `EditTarget.readPart` is a host call — for the `html` target it is cheap (a string slice), but
 * the port makes no such promise for every target (a filesystem or sandbox-backed host could hit a
 * network round trip per part). Re-reading every listed part's content on every `refresh()` would
 * turn "the operator opened the file viewer" into an O(part count) fan-out of host calls, and
 * nothing here can assume that count stays small — see `./target.ts`'s own doc on why
 * `listParts` is the allowlist, not a bound on its size. So `refresh()` only calls `listParts()`;
 * content is fetched lazily, per id, through `readPart()`, and cached. Every mutating operation
 * below (`applyEdits`, `undo`, `redo`, `restoreSnapshot`) in a default session knows the exact before/after
 * content it just wrote — `./apply.ts`'s `ProposedEdit`, `./history.ts`'s
 * `PartChange.before`/`.after` — so the cache is updated from that data directly instead of
 * re-reading the part it just wrote back from the host. Project sessions clear caches instead:
 * their history entries hold revision pointers, and external tools may have changed file bytes.
 */
import { ToolInputError } from '@jini-ai/core';
import type { ApplyOutcome, PartId, PartRef, Snapshot } from './types.js';
import type { EditTarget } from './target.js';
import { applyEdits as applyEditsToTarget, correctionsFor, type ProposedEdit } from './apply.js';
import { createEditHistory, type EditHistory, type EditHistoryOptions, type EditHistoryTransactionOptions,
  type HistoryEntry, type PartChange } from './history.js';
import { TurnChangeConflictError } from './turn-change-receipts.js';

export interface VibecodingSessionArgs {
  /** The host's artifact port. See `./target.ts`. */
  readonly target: EditTarget;
}

export interface VibecodingSessionOptions {
  /** Forwarded to `createEditHistory`. See `./history.ts`'s `EditHistoryOptions`. */
  readonly historyOptions?: EditHistoryOptions;
  /** A project supplies its guarded pointer history instead of a per-file stack. */
  readonly history?: EditHistory;
  /** Whole-turn mutation; owns its history recording and returns aligned outcomes. */
  readonly applyTurn?: (
    input: { readonly edits: readonly ProposedEdit[] },
    options?: EditHistoryTransactionOptions,
  ) => Promise<readonly ApplyOutcome[]>;
}

/**
 * Immutable, point-in-time read of a session. `getSnapshot()` returns the same object reference
 * until something actually changes — required for `useSyncExternalStore`, which re-renders a
 * subscriber whenever the reference it reads changes, not whenever it is merely called again.
 */
export interface VibecodingSessionSnapshot {
  /** `'idle'` until the first `refresh()` resolves; `'error'` reflects the most recent failure, not
   *  a permanently wedged session — a subsequent successful call returns it to `'ready'`. */
  readonly status: 'idle' | 'loading' | 'ready' | 'error';
  /** Every part the host currently advertises, in `EditTarget.listParts()`'s own order. */
  readonly parts: readonly PartRef[];
  /** Cached content, keyed by part id. A part absent from this map has not been read yet — see
   *  this module's doc for why content is lazy rather than eagerly fetched for every part. */
  readonly partContent: ReadonlyMap<PartId, string>;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  /** The most recent operation's failure message, if any. Cleared by the next successful call. */
  readonly lastError: string | undefined;
}

export interface ApplyEditsResult {
  readonly outcomes: readonly ApplyOutcome[];
  /** See `./apply.ts`'s `correctionsFor` — the subset a caller feeds back to the model. */
  readonly corrections: readonly { readonly id: PartId; readonly reason: string }[];
}

export interface VibecodingSession {
  /** The underlying port, for a caller (or test) that needs it directly — e.g. to read the whole
   *  document a host-specific target stores, which is outside this generic session's vocabulary. */
  readonly target: EditTarget;
  /** The underlying undo/redo stack, for a caller that needs `.entries()` for a history UI. */
  readonly history: EditHistory;
  getSnapshot(): VibecodingSessionSnapshot;
  /** Returns an unsubscribe function; the React hook adapts this object API for React. */
  subscribe(args: { readonly listener: () => void }): () => void;
  /** Re-lists parts from the host. Does not re-read content — see this module's doc. */
  refresh(): Promise<void>;
  /** Cached content for `id`, fetching once from the host on first request. */
  readPart(args: { readonly id: PartId }): Promise<string>;
  /** Applies `edits` as one undoable transaction and updates the cache from the edits themselves. */
  applyEdits(
    requiredArgs: { readonly edits: readonly ProposedEdit[] },
    optionalArgs?: EditHistoryTransactionOptions,
  ): Promise<ApplyEditsResult>;
  undo(): Promise<HistoryEntry | null>;
  redo(): Promise<HistoryEntry | null>;
  takeSnapshot(): Promise<Snapshot>;
  restoreSnapshot(args: { readonly snapshot: Snapshot }): Promise<HistoryEntry | null>;
}

interface TurnWork<T> {
  readonly turnId: string;
  readonly work: (session: VibecodingSession) => Promise<T>;
}

export interface VibecodingSessionWithTurns extends VibecodingSession {
  /** Bind the stock tools to the supplied session, then await every tool call before returning. */
  withTurn<T>(required: TurnWork<T>, options?: { readonly label?: string }): Promise<T>;
}

const READY_ERROR = undefined;

type SessionContext = {
  target: EditTarget; history: EditHistory; applyTurn: VibecodingSessionOptions['applyTurn'];
  listVersion: number; errorVersion: number; parts: readonly PartRef[];
  pendingReads: Map<PartId, symbol>;
  listeners: Set<() => void>; partContent: Map<PartId, string>; current: VibecodingSessionSnapshot;
};

/**
 * Builds a session over `target`, with private history by default or injected project history.
 * Injected applyTurn owns whole-turn recording; this session owns notifications and cache invalidation.
 *
 * The returned session starts in `'idle'` with no parts listed — call `refresh()` (or let
 * `useVibecodingSession` do it on mount) to populate it. Nothing here triggers I/O eagerly, so
 * constructing a session has no side effect a caller needs to clean up.
 *
 * @complexity Construction is O(1). See each method for its own cost.
 */
export function createVibecodingSession(
  { target }: VibecodingSessionArgs,
  options: VibecodingSessionOptions = {},
): VibecodingSessionWithTurns {
  const history = options.history ?? createEditHistory({ target }, options.historyOptions);
  // Project turns write through revision pointers, so cached part content is never reusable after them.
  const applyTurn = options.applyTurn;
  const listeners = new Set<() => void>();

  const partContent = new Map<PartId, string>();
  const current: VibecodingSessionSnapshot = {
    status: 'idle',
    parts: [],
    partContent: new Map(partContent),
    canUndo: history.canUndo(),
    canRedo: history.canRedo(),
    lastError: READY_ERROR,
  };

  const context: SessionContext = { target, history, applyTurn, listeners, partContent, current, parts: current.parts, listVersion: 0, errorVersion: 0, pendingReads: new Map() };
  const session: VibecodingSessionWithTurns = {
    target, history,
    getSnapshot: () => context.current,
    subscribe({ listener }) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    refresh: () => refresh(context),
    readPart: input => readPart(context, input),
    applyEdits: (input, options = {}) => applyEdits({ context, edits: input.edits }, options),
    withTurn: (input, options = {}) => withTurn({ context, session, input }, options),
    undo: () => undo(context),
    redo: () => redo(context),
    takeSnapshot: () => run(context, async () => ({ result: await target.snapshot(), patch: {} })),
    restoreSnapshot: input => restoreSnapshot(context, input),
  };
  return session;
}

async function scopedTurnEdits<T>({ context, recording, work, session }: {
  context: SessionContext; recording: EditTarget; session: VibecodingSession; work: TurnWork<T>['work'];
}): Promise<T> {
  let active = true;
  const bound: VibecodingSession = { ...session, applyEdits: async ({ edits }) => {
    if (!active) throw new ToolInputError({ message: 'This edit turn has already ended.' });
    return applyEdits({ context, edits, recording });
  } };
  // Only the session handed to the trusted callback can join this transaction.
  try { return await work(bound); }
  finally { active = false; }
}

async function withTurn<T>(
  { context, session, input }: { context: SessionContext; session: VibecodingSession; input: TurnWork<T> },
  options: { readonly label?: string } = {},
): Promise<T> {
  const { history, applyTurn } = context;
  if (applyTurn) throw new ToolInputError({ message: 'The injected edit turn adapter owns this session’s history.' });
  try {
    return await history.transaction({ work: recording => scopedTurnEdits({ context, session, recording, work: input.work }) },
      { ...options, turnId: input.turnId });
  } finally {
    commit(context, {});
  }
}

/** Replaces `current` with a fresh object carrying `patch`, then notifies subscribers. A fresh
 *  `partContent` Map reference is handed out only when the cache is published
 *  (callers pass a Map in `patch` for that case); reusing the same Map reference otherwise
 *  is what keeps an unrelated status change (e.g. `'loading'` -> `'ready'`) from invalidating a
 *  component's memoized read of `partContent`. Copy the live cache at publication because a
 *  patch can cross several awaits while other operations update the cache and history. */
function commit(context: SessionContext, patch: Partial<VibecodingSessionSnapshot>): void {
  const { listeners, history } = context;
  context.current = {
    ...context.current,
    ...patch,
    ...(patch.partContent ? { parts: context.parts, partContent: new Map(context.partContent) } : {}),
    canUndo: history.canUndo(),
    canRedo: history.canRedo(),
  };
  for (const listener of listeners) listener();
}

/**
 * Runs `work`, tagging the session `'loading'` -> `'ready'`/`'error'` and always returning
 * control to the caller — a rejection is recorded as `lastError` AND rethrown, so a component
 * can render `lastError` passively while a tool handler that needs to fail loudly still can.
 *
 * `work` returns its data `patch` alongside its `result` rather than calling `commit` itself, so
 * the success path here can fold that patch into the SAME commit as the `'ready'` status
 * transition — one notification per operation instead of two, which matters to a
 * `useSyncExternalStore` subscriber re-rendering on every commit.
 */
async function run<T>(context: SessionContext, work: () => Promise<{ result: T; patch: Partial<VibecodingSessionSnapshot> }>, current = () => true): Promise<T> {
  const errorVersion = context.errorVersion;
  commit(context, { status: 'loading' });
  try {
    const { result, patch } = await work();
    if (!current()) return result;
    // An operation can finish after a newer failure. Publish its data without clearing that error.
    const ready = context.errorVersion === errorVersion;
    commit(context, ready ? { ...patch, status: 'ready', lastError: READY_ERROR } : patch);
    return result;
  } catch (thrown) {
    if (current()) commitOperationError(context, thrown);
    throw thrown;
  }
}

function commitOperationError(context: SessionContext, thrown: unknown): void {
  const { applyTurn, partContent } = context;
  const message = thrown instanceof Error ? thrown.message : String(thrown);
  if (applyTurn) invalidateContent(context);
  if (thrown instanceof TurnChangeConflictError) {
    // A rejected replay proves those cached values are no longer safe to serve.
    for (const id of thrown.conflicts) invalidateContent(context, id);
  }
  context.errorVersion += 1;
  commit(context, { status: 'error', lastError: message, partContent });
}

// A read started before a write or eviction must not repopulate the cache afterwards.
function invalidateContent(context: SessionContext, id?: PartId): void {
  if (id === undefined) {
    context.pendingReads.clear();
    context.partContent.clear();
  } else {
    context.pendingReads.delete(id);
    context.partContent.delete(id);
  }
}

/** Mirrors a replayed change in the cache. Undoing creation keeps empty content because the
 *  target's upsert port has no delete operation; see `./history.ts`. */
function cacheChange(context: SessionContext, change: PartChange, side: 'after' | 'before'): void {
  const { partContent } = context;
  context.pendingReads.delete(change.id);
  partContent.set(change.id, side === 'after' ? change.after : change.before);
}

// A refresh may still be in flight when an edit starts a newer listing. Only the
// latest request can replace the list or decide which cached ids disappeared.
async function listParts(context: SessionContext, version = ++context.listVersion): Promise<void> {
  const parts = await context.target.listParts();
  if (version === context.listVersion) context.parts = [...parts];
}

/** Mirrors a recorded snapshot restore in the cache and re-reads the part list it may have grown. */
async function restoredPatch(context: SessionContext, entry: HistoryEntry): Promise<Partial<VibecodingSessionSnapshot>> {
  const { applyTurn, partContent } = context;
  if (applyTurn) invalidateContent(context);
  else for (const change of entry.changes) cacheChange(context, change, 'after');
  await listParts(context);
  return { partContent };
}

function refresh(context: SessionContext): Promise<void> {
  const { applyTurn, partContent, parts: previousParts } = context;
  const version = ++context.listVersion;
  const current = () => version === context.listVersion;
  return run(context, async () => {
    await listParts(context, version);
    if (!current()) return { result: undefined, patch: {} };
    if (applyTurn) invalidateContent(context);
    const known = new Set(context.parts.map((p) => p.id));
    // Drop cached content for parts the host no longer lists — stale content for an
    // unaddressable id would otherwise linger forever with nothing to invalidate it.
    // Only a previously known part can disappear. A read of an unlisted id can still
    // report the host's diagnostic when the initial listing completes first.
    for (const id of [...partContent.keys(), ...previousParts.map(part => part.id)]) {
      if (!known.has(id)) invalidateContent(context, id);
    }
    return {
      result: undefined,
      patch: { partContent },
    };
  }, current);
}

async function readPart(context: SessionContext, { id }: { readonly id: PartId }): Promise<string> {
  const { target, applyTurn, partContent, pendingReads } = context;
  const token = Symbol();
  pendingReads.set(id, token);
  const current = () => pendingReads.get(id) === token;
  try {
    return await run(context, async () => {
      const cached = applyTurn ? undefined : partContent.get(id);
      if (cached !== undefined) return { result: cached, patch: {} };
      const content = await target.readPart({ id });
      if (!current()) return { result: partContent.get(id) ?? content, patch: {} };
      if (applyTurn) partContent.clear();
      partContent.set(id, content);
      return { result: content, patch: { partContent } };
    }, current);
  } finally {
    if (current()) pendingReads.delete(id);
  }
}

type EditBatch = { context: SessionContext; edits: readonly ProposedEdit[]; recording?: EditTarget };

function executeBatch({ context, edits, recording }: EditBatch, options: EditHistoryTransactionOptions): Promise<readonly ApplyOutcome[]> {
  if (recording) return applyEditsToTarget({ target: recording, edits });
  if (context.applyTurn) return context.applyTurn({ edits }, options);
  return context.history.transaction({ work: target => applyEditsToTarget({ target, edits }) }, options);
}

function applyEdits(batch: EditBatch, options: EditHistoryTransactionOptions = {}): Promise<ApplyEditsResult> {
  const { context, edits } = batch;
  const { applyTurn, partContent } = context;
  return run(context, async () => {
    const outcomes = await executeBatch(batch, options);
    if (applyTurn) invalidateContent(context);
    cacheAppliedEdits(context, edits, outcomes);
    await listParts(context);
    return {
      result: { outcomes, corrections: correctionsFor({ outcomes }) },
      patch: { partContent },
    };
  });
}

function cacheAppliedEdits(context: SessionContext, edits: readonly ProposedEdit[], outcomes: readonly ApplyOutcome[]): void {
  const { applyTurn, partContent } = context;
  // Outcomes are aligned with proposals, including repeated ids. Matching only by id
  // would cache the first proposal instead of the last successful write for that part.
  // This pass is O(edits.length), with no additional reads through the target port.
  for (const [index, outcome] of outcomes.entries()) {
    if (outcome.status !== 'applied') continue;
    const edit = edits[index];
    if (edit && !applyTurn) {
      context.pendingReads.delete(edit.id);
      partContent.set(edit.id, edit.content);
    }
  }
}

async function replayedPatch(context: SessionContext, entry: HistoryEntry, side: 'before' | 'after'): Promise<Partial<VibecodingSessionSnapshot>> {
  const { applyTurn, partContent } = context;
  // Guarded replay can remove a newly created part instead of leaving an empty one.
  const reload = Boolean(applyTurn || entry.receipt);
  if (reload) invalidateContent(context);
  else {
    // Undo replays in reverse order. Repeated ids must leave the earliest before value
    // cached, matching what history wrote to the target.
    const changes = side === 'before' ? [...entry.changes].reverse() : entry.changes;
    for (const change of changes) cacheChange(context, change, side);
  }
  if (reload) await listParts(context);
  return { partContent };
}

function undo(context: SessionContext): Promise<HistoryEntry | null> {
  return run(context, async () => {
    const entry = await context.history.undo();
    return { result: entry, patch: entry ? await replayedPatch(context, entry, 'before') : {} };
  });
}

function redo(context: SessionContext): Promise<HistoryEntry | null> {
  return run(context, async () => {
    const entry = await context.history.redo();
    return { result: entry, patch: entry ? await replayedPatch(context, entry, 'after') : {} };
  });
}

function restoreSnapshot(context: SessionContext, { snapshot }: { readonly snapshot: Snapshot }): Promise<HistoryEntry | null> {
  const { history } = context;
  return run(context, async () => {
    const entry = await history.restore({ snapshot });
    // A restore that already matched records no entry and changes nothing to mirror.
    return { result: entry, patch: entry ? await restoredPatch(context, entry) : {} };
  });
}

