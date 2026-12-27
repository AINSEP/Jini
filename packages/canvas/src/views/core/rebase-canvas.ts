import { canonicalJson, isNonArrayRecord } from '@jini-ai/core/records';
import { canvasFailure, canvasRootId, type CanvasCatalog, type CanvasDocument, type CanvasNode, type CanvasResult } from './document.js';
import { validateCanvas } from './validate.js';

export type CanvasAppendOrder = 'local-first' | 'remote-first';

class ConcurrentCanvasEdit extends Error {}

/** JSON object key order is not an edit. Array order, including children, is. */
export function equalValue(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (left === undefined || right === undefined) return false;
  return canonicalJson({ value: left }) === canonicalJson({ value: right });
}

function merge<T>(base: T, local: T, remote: T): T {
  if (equalValue(local, base)) return remote;
  if (equalValue(remote, base) || equalValue(remote, local)) return local;
  throw new ConcurrentCanvasEdit('Concurrent changes to a Canvas field');
}

function isAppend(before: readonly string[], after: readonly string[]): boolean {
  return before.every((id, index) => after[index] === id);
}

function mergeAppends(first: readonly string[], second: readonly string[]): readonly string[] {
  const secondIds = new Set(second);
  const firstIds = new Set(first);
  const anchors = second.filter(id => firstIds.has(id));
  if (!equalValue(anchors, first.filter(id => secondIds.has(id)))) {
    throw new ConcurrentCanvasEdit('Concurrent appends disagree on child order');
  }

  // Shared children fix both sequences in place. Fill each gap from the preferred sequence before the other one.
  const merged: string[] = [];
  let here = 0;
  let there = 0;
  for (const anchor of anchors) {
    const firstEnd = first.indexOf(anchor, there);
    const secondEnd = second.indexOf(anchor, here);
    merged.push(...first.slice(there, firstEnd), ...second.slice(here, secondEnd), anchor);
    there = firstEnd + 1;
    here = secondEnd + 1;
  }
  return [...merged, ...first.slice(there), ...second.slice(here)];
}

function orderedChildren(base: readonly string[] | undefined, local: readonly string[] | undefined, remote: readonly string[] | undefined, appendOrder: CanvasAppendOrder): readonly string[] | undefined {
  const before = base ?? [];
  // Independent insertions at the end have one deterministic order. Reorders are never guessed.
  if (local && remote && isAppend(before, local) && isAppend(before, remote)) {
    // Shared anchors retain their order even when the preferred side changes.
    const [first, second] = appendOrder === 'local-first' ? [local, remote] : [remote, local];
    return [...before, ...mergeAppends(first.slice(before.length), second.slice(before.length))];
  }
  return merge(base, local, remote);
}

function mergeValue(base: unknown, local: unknown, remote: unknown): unknown {
  const before = { value: base }, edited = { value: local }, incoming = { value: remote };
  if (isNonArrayRecord(before) && isNonArrayRecord(edited) && isNonArrayRecord(incoming)) {
    return mergeRecord(before.value, edited.value, incoming.value);
  }
  return merge(base, local, remote);
}

function mergeRecord<T extends object>(base: T, local: T, remote: T): T {
  const keys = new Set([...Object.keys(base), ...Object.keys(local), ...Object.keys(remote)] as (keyof T)[]);
  const value = (record: T, key: keyof T): unknown => Object.hasOwn(record, key) ? record[key] : undefined;
  return Object.fromEntries([...keys].map(key => [key, mergeValue(value(base, key), value(local, key), value(remote, key))])
    .filter(([, merged]) => merged !== undefined)) as T;
}

function mergeNode(base: CanvasNode | undefined, local: CanvasNode | undefined, remote: CanvasNode | undefined, appendOrder: CanvasAppendOrder): CanvasNode | undefined {
  if (!base || !local || !remote) return merge(base, local, remote);
  const { children: before, ...saved } = base;
  const { children: edited, ...draft } = local;
  const { children: incoming, ...current } = remote;
  const children = orderedChildren(before, edited, incoming, appendOrder);
  return { ...mergeRecord(saved, draft, current), ...(children ? { children } : {}) };
}

function mergeNodes(base: CanvasDocument, local: CanvasDocument, remote: CanvasDocument, appendOrder: CanvasAppendOrder): readonly CanvasNode[] {
  const index = (document: CanvasDocument): Map<string, CanvasNode> => new Map(document.nodes.map(node => [node.id, node]));
  const [before, draft, current] = [index(base), index(local), index(remote)];
  const ids = new Set([...current.keys(), ...draft.keys(), ...before.keys()]);
  return [...ids].flatMap(id => mergeNode(before.get(id), draft.get(id), current.get(id), appendOrder) ?? []);
}

function rebaseDocument({ base, local, remote, appendOrder }: {
  base: CanvasDocument; local: CanvasDocument; remote: CanvasDocument; appendOrder: CanvasAppendOrder;
}): CanvasDocument {
  const { nodes: _before, ...saved } = base;
  const { nodes: _edited, ...draft } = local;
  const { nodes: _incoming, ...current } = remote;
  return { ...mergeRecord(saved, draft, current), nodes: mergeNodes(base, local, remote, appendOrder) };
}

// Default order:
// Shared children fix both sequences in place. In each gap, put remote-only additions first.
/** Merge independent additions between shared children. Defaults to remote-first order. */
export function rebaseCanvas({ base, local, remote, catalog }: {
  readonly base: CanvasDocument; readonly local: CanvasDocument; readonly remote: CanvasDocument; readonly catalog: CanvasCatalog;
}, { appendOrder = 'remote-first' }: { appendOrder?: CanvasAppendOrder | undefined } = {}): CanvasResult {
  for (const value of [base, local, remote]) {
    const validated = validateCanvas({ value, catalog });
    if (!validated.ok) return validated;
  }
  if ([local, remote].some(document => canvasRootId(document) !== canvasRootId(base))) return canvasFailure('conflict');
  try {
    return validateCanvas({ value: rebaseDocument({ base, local, remote, appendOrder }), catalog });
  } catch (error) {
    if (error instanceof ConcurrentCanvasEdit) return canvasFailure('conflict');
    throw error;
  }
}
