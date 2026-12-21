import type { CommandHistoryRecorder, CommandHistoryStep } from '@jini-ai/core';
import { ToolInputError, type ToolPolicy, type ToolRegistration } from '@jini-ai/core';
import { requireInputRecord, requireString } from '@jini-ai/core/registration-kit';
import { DEFAULT_HISTORY_LIMIT } from './history.js';

type Direction = 'undo' | 'redo';
type Reversible = Extract<CommandHistoryStep, { undo: unknown }>;
interface Checkpoint { readonly id: string; readonly steps: readonly CommandHistoryStep[] }
interface RetiredCheckpoint { readonly id: string; readonly stepIds: readonly string[] }
interface Stacks {
  readonly past: readonly Checkpoint[];
  readonly future: readonly Checkpoint[];
  /** Persist this bounded window with the stacks or retired-step deduplication is lost on restart. */
  readonly retiredCheckpoints?: readonly RetiredCheckpoint[];
}
export interface CommandHistoryState extends Stacks { readonly revision: string }
interface Replay {
  readonly scope: string;
  readonly direction: Direction;
  readonly steps: readonly Reversible[];
}
interface Blocker { readonly stepId: string; readonly reason: 'irreversible' | 'unverified' | 'stale' }
type Outcome = { status: 'applied' | 'stale' | 'not-found' } | { status: 'blocked'; blockers: readonly Blocker[] };

export interface CommandHistoryPorts {
  readonly store: {
    get(input: { scope: string }): Promise<CommandHistoryState>;
    save(input: { scope: string; expectedRevision: string; history: Stacks }): Promise<boolean>;
  };
  readonly replay: {
    verify(input: Replay): Promise<readonly string[]>;
    /** Reauthorize and compare resource and history revisions in the same transaction as
     * replay. Commit the ordered operations and update both stacks together, or write nothing. */
    commit(input: Replay & { expectedRevision: string; history: Stacks }): Promise<
      { status: 'applied' | 'stale' } | { status: 'blocked'; conflicts: readonly string[] }
    >;
  };
}

function describe(checkpoint: Checkpoint) {
  return { id: checkpoint.id, steps: checkpoint.steps.map(({ id, actor, label, reason }) => ({
    id, actor, label, reversible: reason === undefined,
  })) };
}

function staleSteps(ids: readonly string[]): Blocker[] {
  return ids.map(stepId => ({ stepId, reason: 'stale' }));
}

function prepare(checkpoint: Checkpoint, direction: Direction) {
  const blockers: Blocker[] = [];
  const steps: Reversible[] = [];
  for (const step of checkpoint.steps) {
    if (step.reason !== undefined) blockers.push({ stepId: step.id, reason: step.reason });
    else steps.push(step);
  }
  return { blockers, steps: direction === 'undo' ? steps.reverse() : steps };
}

function stack(state: Stacks, direction: Direction): readonly Checkpoint[] {
  return direction === 'undo' ? state.past : state.future;
}

/** Keep the newest `limit` retired step IDs, trimming a checkpoint's oldest steps if needed. */
function recentRetired(entries: readonly RetiredCheckpoint[], limit: number): RetiredCheckpoint[] {
  const latest: RetiredCheckpoint[] = [];
  let remaining = limit;
  for (let index = entries.length - 1; index >= 0 && remaining > 0; index--) {
    const { id, stepIds } = entries[index]!;
    if (stepIds.length === 0) continue;
    const kept = stepIds.slice(-remaining);
    latest.push({ id, stepIds: kept });
    remaining -= kept.length;
  }
  return latest.reverse();
}

function moveHead(state: Stacks, checkpoint: Checkpoint, direction: Direction, limit: number): Stacks {
  const retired = recentRetired(state.retiredCheckpoints ?? [], limit);
  const history = retired.length ? { retiredCheckpoints: retired } : {};
  return direction === 'undo'
    ? { ...history, past: state.past.slice(0, -1), future: [...state.future, checkpoint] }
    : { ...history, past: [...state.past, checkpoint], future: state.future.slice(0, -1) };
}

function appendStep(state: Stacks, checkpointId: string, step: CommandHistoryStep, limit: number): Stacks {
  const { past, future, retiredCheckpoints = [] } = state;
  const head = past.at(-1);
  const nextPast = head?.id === checkpointId
    ? [...past.slice(0, -1), { id: checkpointId, steps: [...head.steps, step] }]
    : [...past, { id: checkpointId, steps: [step] }];
  // Redo is stacked in undo order, so reverse it before appending retired receipts oldest-first.
  const dropped = [...nextPast.slice(0, -limit), ...[...future].reverse()];
  const retired = recentRetired([...retiredCheckpoints, ...dropped
    .map(entry => ({ id: entry.id, stepIds: entry.steps.slice(-limit).map(step => step.id) }))], limit);
  return { past: nextPast.slice(-limit), future: [], ...(retired.length ? { retiredCheckpoints: retired } : {}) };
}

function describeHistoryPage({ past, cursor, pageSize }: { past: readonly Checkpoint[]; cursor: string | undefined; pageSize: number }) {
  const rows = [...past].reverse();
  const start = cursor === undefined ? 0 : rows.findIndex(row => row.id === cursor) + 1;
  if (cursor !== undefined && start === 0) throw new ToolInputError({ message: 'The history cursor is no longer available.' });
  const page = rows.slice(start, start + pageSize);
  return { items: page.map(describe), nextCursor: start + page.length < rows.length ? page.at(-1)?.id ?? null : null };
}

/** The durable counterpart to the editor's in-memory edit history. Receipts contain data, never executable closures. */
export function createCommandHistory({ store, replay }: CommandHistoryPorts, { limit = DEFAULT_HISTORY_LIMIT }: { limit?: number } = {}) {
  if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError('History retention must be a positive integer.');
  const record: CommandHistoryRecorder['record'] = async ({ scope, checkpointId, step }) => {
    const state = await store.get({ scope });
    const { past, future, revision } = state;
    const retiredCheckpoints = recentRetired(state.retiredCheckpoints ?? [], limit);
    const active = [...past, ...future];
    if (retiredCheckpoints.some(entry => entry.stepIds.includes(step.id))
      || active.some(entry => entry.steps.some(prior => prior.id === step.id))) return { status: 'duplicate' };
    const head = past.at(-1);
    // Turns must close in commit order. Never let a late receipt rewrite an old checkpoint.
    if (head?.id !== checkpointId && (active.some(entry => entry.id === checkpointId)
      || retiredCheckpoints.some(entry => entry.id === checkpointId))) return { status: 'stale' };
    const history = appendStep({ past, future, retiredCheckpoints }, checkpointId, step, limit);
    return { status: await store.save({ scope, expectedRevision: revision, history })
      ? 'recorded' : 'stale' };
  };

  return {
    record,
    async list({ scope, cursor, limit: pageSize = 20 }: { scope: string; cursor?: string; limit?: number }) {
      if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100) throw new ToolInputError({ message: 'History limit must be 1–100.' });
      const { past } = await store.get({ scope });
      return describeHistoryPage({ past, cursor, pageSize });
    },
    async preview({ scope, direction, checkpointId }: { scope: string; direction: Direction; checkpointId?: string }) {
      const state = await store.get({ scope });
      const checkpoint = stack(state, direction).at(-1);
      if (!checkpoint || (checkpointId !== undefined && checkpoint.id !== checkpointId)) {
        return { revision: state.revision, checkpoint: null, blockers: [] };
      }
      const { blockers, steps } = prepare(checkpoint, direction);
      return { revision: state.revision, checkpoint: describe(checkpoint), blockers: [
        ...blockers, ...staleSteps(await replay.verify({ scope, direction, steps })),
      ] };
    },
    async apply({ scope, direction, checkpointId, expectedRevision }: {
      scope: string; direction: Direction; checkpointId: string; expectedRevision: string;
    }): Promise<Outcome> {
      const state = await store.get({ scope });
      if (state.revision !== expectedRevision) return { status: 'stale' };
      const checkpoint = stack(state, direction).at(-1);
      if (checkpoint?.id !== checkpointId) return { status: 'not-found' };
      const { blockers, steps } = prepare(checkpoint, direction);
      if (blockers.length) return { status: 'blocked', blockers };
      const result = await replay.commit({ scope, direction, steps, expectedRevision, history: moveHead(state, checkpoint, direction, limit) });
      return result.status === 'blocked' ? { status: 'blocked', blockers: staleSteps(result.conflicts) } : result;
    },
  };
}

export type CommandHistory = ReturnType<typeof createCommandHistory>;

function bindHistoryRegistration(policy: ToolPolicy) {
  return (id: string, copy: Pick<ToolRegistration['descriptor'], 'purpose' | 'description' | 'metadata'>, readOnly: boolean, properties: Record<string, unknown>,
    required: string[], invoke: (input: Record<string, unknown>, scope: string) => Promise<unknown>): ToolRegistration => ({
    descriptor: { id, ...copy, readOnly, sideEffects: readOnly ? 'none' : 'mutates-durable-state',
      inputSchema: { type: 'object', properties, required, additionalProperties: false } },
    policy,
    handler: ({ input, principal, signal }) => {
      signal.throwIfAborted();
      const record = requireInputRecord({ input });
      return invoke(record, principal.id);
    },
  });
}

function readHistoryDirection({ direction }: Record<string, unknown>) {
  // Tool handlers validate direction even when invoked without the descriptor's schema.
  if (direction === 'undo' || direction === 'redo') return direction;
  throw new ToolInputError({ message: 'Choose undo or redo.' });
}

/** Register scoped history through the host policy and executor. */
export function createHistoryToolRegistrations({ history, policy }: {
  history: CommandHistory;
  policy: ToolPolicy;
}): ToolRegistration[] {
  const string = { type: 'string', minLength: 1 };
  const direction = { enum: ['undo', 'redo'] };
  const registration = bindHistoryRegistration(policy);
  return [
    registration('history.list', {
      purpose: 'List the calling principal’s committed checkpoints.',
      description: [
        'List the calling principal’s committed checkpoints.',
        'Use when: You want to see recent changes or page through earlier checkpoints.',
        'Don\'t use when: You need to check if the latest undo or redo can run. Use history.preview.',
        'Arguments: Optional limit is 1–100 and defaults to 20. Pass the previous nextCursor as cursor to continue.',
        'Returns: items with checkpoint and step details, newest first, and nextCursor or null. Only the undo stack is listed.',
        'Side effects: Reads history.',
        'Fails when: ToolInputError if limit is outside 1–100 or cursor is no longer available.',
      ].join('\n'),
      metadata: { search: {
        keywords: 'recent changes edit history checkpoints',
        queries: [
          'Show me my recent changes.',
          'What did I edit earlier?',
        ],
      } },
    }, true,
      { cursor: string, limit: { type: 'integer', minimum: 1, maximum: 100 } }, [], (input, scope) => history.list({
        scope, ...(typeof input.cursor === 'string' ? { cursor: input.cursor } : {}),
        ...(typeof input.limit === 'number' ? { limit: input.limit } : {}),
      })),
    registration('history.preview', {
      purpose: 'Preview the latest available undo or redo for the calling principal.',
      description: [
        'Preview the latest available undo or redo for the calling principal.',
        'Use when: You need to see which steps would be replayed and whether any block the operation.',
        'Don\'t use when: You already reviewed the checkpoint and want to replay it. Use history.apply.',
        'Arguments: Pass direction (undo or redo). Optionally pass checkpointId to require that it matches the top of that stack.',
        'Returns: revision, checkpoint details or null, and blockers with stepId and reason.',
        'Side effects: Reads history and verifies replay steps without applying them.',
        'Fails when: ToolInputError if direction is neither undo nor redo. An unavailable or nonmatching checkpoint returns null.',
      ].join('\n'),
      metadata: { search: {
        keywords: 'preview undo preview redo check changes',
        queries: [
          'What happens if I undo that?',
          'Can my last change be redone?',
        ],
      } },
    }, true,
      { direction, checkpointId: string }, ['direction'], (input, scope) => history.preview({
        scope, direction: readHistoryDirection(input), ...(typeof input.checkpointId === 'string' ? { checkpointId: input.checkpointId } : {}),
      })),
    registration('history.apply', {
      purpose: 'Apply a reviewed undo or redo for the calling principal.',
      description: [
        'Apply a reviewed undo or redo for the calling principal.',
        'Use when: You have reviewed the latest available checkpoint and want to replay it.',
        'Don\'t use when: You need to learn which checkpoint is available or get its revision. Use history.preview.',
        'Arguments: Pass direction (undo or redo), checkpointId, and expectedRevision from history.preview.',
        'Returns: status is applied, stale, not-found, or blocked. A blocked result includes blockers with stepId and reason.',
        'Side effects: On success, replays the steps and moves the checkpoint between history stacks in the same commit.',
        'Fails when: ToolInputError for invalid direction or missing required strings. Stale revisions, unavailable checkpoints, and blockers are returned as statuses.',
      ].join('\n'),
      metadata: { search: {
        keywords: 'undo changes redo changes restore edit',
        queries: [
          'Undo my last edit.',
          'Redo the change I just undid.',
        ],
      } },
    }, false,
      { direction, checkpointId: string, expectedRevision: string }, ['direction', 'checkpointId', 'expectedRevision'], (input, scope) => history.apply({
        scope, direction: readHistoryDirection(input), checkpointId: requireString({ input, key: 'checkpointId' }),
        expectedRevision: requireString({ input, key: 'expectedRevision' }),
      })),
  ];
}
