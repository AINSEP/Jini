/**
 * @file Keeps writes to one item in the order they arrived while approvals are open. A call that
 * waits for a person holds up only later writes to the same item in its run; reads and writes to
 * other items continue.
 */
import { isReadOnlyTool, type ToolDescriptor } from '@jini-ai/core';

/** Fields that name the space a call works in, not the thing it changes. */
const SCOPE_FIELDS: ReadonlySet<string> = new Set(['workspaceId', 'siteId', 'tenantId', 'idempotencyKey', 'operationKey']);
const ITEM_FIELD = /^(?:id|ids|slug|key|path)$|(?:Id|Ids|_id|_ids|Slug|Key)$/;
const MAX_DEPTH = 4;

/**
 * The items a call changes, as far as its input says: every identifier-like value (`id`, `slug`,
 * `key`, `path`, `…Id`, `…Ids`), at any of the first few levels. Values are compared without their
 * field name, so `{ id }` on one tool and `{ postId }` on another match. A call that names no item
 * is ordered against other calls of the same tool.
 *
 * @complexity O(n) in the number of input values within the depth bound.
 */
export function changedItemKeys({ toolId, input }: { toolId: string; input: unknown }, _optional: Record<string, never> = {}): ReadonlySet<string> {
  const keys = new Set<string>();
  collect({ value: input, depth: 0, named: false, keys });
  if (keys.size === 0) keys.add(`tool:${toolId}`);
  return keys;
}

function collect({ value, depth, named, keys }: { value: unknown; depth: number; named: boolean; keys: Set<string> }): void {
  if (typeof value === 'string' || typeof value === 'number') {
    if (named && value !== '') keys.add(`item:${value}`);
    return;
  }
  if (typeof value !== 'object' || value === null || depth >= MAX_DEPTH) return;
  // A list keeps its field's meaning: every entry of `ids` is an identifier.
  if (Array.isArray(value)) {
    for (const entry of value) collect({ value: entry, depth: depth + 1, named, keys });
    return;
  }
  for (const [field, entry] of Object.entries(value)) {
    if (!SCOPE_FIELDS.has(field)) collect({ value: entry, depth: depth + 1, named: ITEM_FIELD.test(field), keys });
  }
}

interface Entry {
  readonly keys: ReadonlySet<string>;
  /** Later writes to the same item wait for this call. Set once and never cleared. */
  holds: boolean;
  readonly done: Promise<void>;
  readonly finish: () => void;
}

export interface ToolCallPlace {
  /**
   * `undefined` when the call may proceed now; otherwise a promise that settles when every earlier
   * holding write to the same item has finished, or the signal aborts. Stays synchronous on the
   * free path so an unblocked handler still starts on the same tick.
   */
  turn(): Promise<void> | undefined;
  /** The call ended, however it ended. Releases whoever waits behind it. */
  leave(): void;
}

export interface ToolCallOrder {
  join(call: {
    runId: string; executionId: string; toolId: string; input: unknown; descriptor: ToolDescriptor;
    /** True when the call can stop for a person before it changes anything. */
    mayAsk: boolean;
    /** Calls this one runs inside. A nested call never waits on them, or at all. */
    ancestorExecutionIds: readonly string[];
    signal: AbortSignal;
  }): ToolCallPlace | undefined;
  /** A call opened an approval at run time: from now on it holds its item. */
  asked(required: { runId: string; executionId: string }): void;
  /** The waiting call, outside `executionId`'s own chain, that a write to these items would overtake. */
  waitingOn(required: { runId: string; executionId: string; waiting: ReadonlyMap<string, string> }): string | undefined;
}

/**
 * Per-run arrival order of the writes that are still open. Top-level calls wait only on calls that
 * arrived earlier, so waits cannot form a cycle; nested calls never wait (they are refused instead,
 * see `waitingOn`), because a parent they would wait behind could be waiting on their parent.
 *
 * @complexity `turn` is O(c * k) in the run's open writes and their item keys.
 */
export function createToolCallOrder(_required: Record<string, never> = {}, _optional: Record<string, never> = {}): ToolCallOrder {
  const runs = new Map<string, Map<string, Entry & { readonly ancestors: ReadonlySet<string> }>>();
  const overlaps = (a: ReadonlySet<string>, b: ReadonlySet<string>) => [...a].some(key => b.has(key));
  return {
    join({ runId, executionId, toolId, input, descriptor, mayAsk, ancestorExecutionIds, signal }) {
      if (isReadOnlyTool({ descriptor })) return undefined;
      let finish!: () => void;
      const done = new Promise<void>(resolve => { finish = resolve; });
      const entry = { keys: changedItemKeys({ toolId, input }), holds: mayAsk, done, finish, ancestors: new Set(ancestorExecutionIds) };
      const calls = runs.get(runId) ?? new Map<string, typeof entry>();
      runs.set(runId, calls.set(executionId, entry));
      const blocker = () => {
        for (const [id, earlier] of calls) {
          if (id === executionId) return undefined;
          if (earlier.holds && !entry.ancestors.has(id) && overlaps(earlier.keys, entry.keys)) return earlier;
        }
        return undefined;
      };
      const wait = async () => {
        const aborted = new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
        for (let ahead = blocker(); ahead && !signal.aborted; ahead = blocker()) await Promise.race([ahead.done, aborted]);
      };
      return {
        turn() {
          if (entry.ancestors.size > 0 || signal.aborted || !blocker()) return undefined;
          // A call that had to queue keeps its place: whoever arrives after it stays behind it.
          entry.holds = true;
          return wait();
        },
        leave() {
          calls.delete(executionId);
          if (calls.size === 0 && runs.get(runId) === calls) runs.delete(runId);
          finish();
        },
      };
    },
    asked({ runId, executionId }) {
      const entry = runs.get(runId)?.get(executionId);
      if (entry) entry.holds = true;
    },
    waitingOn({ runId, executionId, waiting }) {
      const calls = runs.get(runId);
      const entry = calls?.get(executionId);
      if (!entry || entry.ancestors.size === 0) return undefined;
      for (const [id, toolId] of waiting) {
        const other = calls!.get(id);
        if (other && id !== executionId && !entry.ancestors.has(id) && overlaps(other.keys, entry.keys)) return toolId;
      }
      return undefined;
    },
  };
}
