/**
 * @file Keeps writes to one item in the order they arrived while approvals are open. A call that
 * waits for a person holds up only later writes to the same item in its run; reads and writes to
 * other items continue.
 */
import type { CreateToolExecutorOptions } from './tool-executor-types.js';

/** Fields that name the space a call works in, not the thing it changes. */
const SCOPE_FIELDS: ReadonlySet<string> = new Set(['workspaceId', 'siteId', 'tenantId', 'idempotencyKey', 'operationKey']);
const ITEM_FIELD = /^(?:id|ids|slug|key|path)$|(?:Id|Ids|_id|_ids|Slug|Key)$/;
const MAX_DEPTH = 4;

/**
 * The items a call changes, as far as its input says: every identifier-like value (`id`, `slug`,
 * `key`, `path`, `…Id`, `…Ids`), at any of the first few levels. Values are compared without their
 * field name, so `{ id }` on one tool and `{ postId }` on another match. A host can supply explicit keys
 * for tools with opaque arguments.
 *
 * @complexity O(n) in the number of input values within the depth bound.
 */
function changedItemKeys({ input }: { toolId: string; input: unknown }, _optional: Record<string, never> = {}): ReadonlySet<string> {
  const keys = new Set<string>();
  collect({ value: input, depth: 0, named: false, keys });
  return keys;
}

function isItemValue(value: unknown): value is string | number {
  return typeof value === 'number' || (typeof value === 'string' && value !== '');
}

function collect({ value, depth, named, keys }: { value: unknown; depth: number; named: boolean; keys: Set<string> }): void {
  if (isItemValue(value)) {
    if (named) keys.add(`item:${value}`);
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
  toolId: string;
  keys: ReadonlySet<string>;
  ancestors: readonly string[];
  hold: ReturnType<typeof reservation> | undefined;
}

function reservation() {
  let release!: () => void;
  const ready = new Promise<void>(resolve => { release = resolve; });
  return { ready, release };
}

function overlaps(a: Entry, b: Entry) {
  if (!a.keys.size && !b.keys.size) return a.toolId === b.toolId;
  for (const key of a.keys) if (b.keys.has(key)) return true;
  return false;
}

function opaqueConflict(a: Entry, b: Entry) {
  return !a.keys.size && !b.keys.size && a.toolId !== b.toolId;
}

async function waitForCalls(calls: Promise<void>[], signal: AbortSignal) {
  let cancel!: () => void;
  const aborted = new Promise<void>(resolve => { cancel = resolve; });
  signal.addEventListener('abort', cancel, { once: true });
  try { await Promise.race([Promise.all(calls), aborted]); }
  finally { signal.removeEventListener('abort', cancel); }
}

/** Reserve arrival order before policy I/O. Only earlier calls can be dependencies.
 * Nested calls cannot wait on their parent or on another parent's nested work. */
export function createToolCallOrder(writeKeys: CreateToolExecutorOptions['writeKeys']) {
  const runs = new Map<string, Map<string, Entry>>();
  function join({ runId, executionId, toolId, input, ancestors }: {
    runId: string; executionId: string; toolId: string; input: unknown; ancestors: readonly string[];
  }) {
    const keys = writeKeys?.({ toolId, input }) ?? changedItemKeys({ toolId, input });
    const entries = runs.get(runId) ?? new Map<string, Entry>();
    const entry: Entry = { toolId, keys: new Set(keys), ancestors, hold: reservation() };
    function cleared() {
      entry.hold?.release();
      entry.hold = undefined;
    }
    entries.set(executionId, entry);
    runs.set(runId, entries);
    return {
      cleared,
      // A handler can open its own approval after dispatch. Keep that write ahead until it settles.
      holdForApproval() {
        entry.hold ??= reservation();
      },
      turn(signal: AbortSignal) {
        if (!entries.has(executionId) || ancestors.length || signal.aborted) return undefined;
        const ahead: Promise<void>[] = [];
        for (const earlier of entries.values()) {
          if (earlier === entry) break;
          if (earlier.hold && overlaps(earlier, entry)) ahead.push(earlier.hold.ready);
        }
        return ahead.length ? waitForCalls(ahead, signal) : undefined;
      },
      leave() {
        if (!entries.delete(executionId)) return;
        if (entries.size === 0) runs.delete(runId);
        cleared();
      },
    };
  }

  function conflict(runId: string, id: string, waiting: ReadonlyMap<string, string>) {
    const entries = runs.get(runId);
    if (!entries) return undefined;
    const call = entries.get(id);
    if (!call) return undefined;
    for (const [otherId, tool] of waiting) {
      const other = entries.get(otherId);
      if (!other || otherId === id || call.ancestors.includes(otherId)) continue;
      // Preserve the refusal when neither write identifies what it changes.
      if (opaqueConflict(call, other)) return tool;
      if (call.ancestors.length && overlaps(call, other)) return tool;
    }
    return undefined;
  }
  return { join, conflict };
}
