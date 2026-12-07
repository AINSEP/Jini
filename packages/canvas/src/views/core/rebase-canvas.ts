import { canonicalJson, isNonArrayRecord } from '@jini-ai/core/records';
import { canvasFailure, type CanvasCatalog, type CanvasDocument, type CanvasNode, type CanvasResult } from './document.js';
import { validateCanvas } from './validate.js';

class ConcurrentCanvasEdit extends Error {}

/** JSON object key order is not an edit. Array order, including children, is. */
function equalValue(left: unknown, right: unknown): boolean {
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

function mergeAppends(local: readonly string[], remote: readonly string[]): readonly string[] {
  const localIds = new Set(local);
  const remoteIds = new Set(remote);
  const anchors = local.filter(id => remoteIds.has(id));
  if (!equalValue(anchors, remote.filter(id => localIds.has(id)))) {
    throw new ConcurrentCanvasEdit('Concurrent appends disagree on child order');
  }

  // Shared children fix both sequences in place. In each gap, put remote-only additions first.
  const merged: string[] = [];
  let here = 0;
  let there = 0;
  for (const anchor of anchors) {
    const remoteEnd = remote.indexOf(anchor, there);
    const localEnd = local.indexOf(anchor, here);
    merged.push(...remote.slice(there, remoteEnd), ...local.slice(here, localEnd), anchor);
    there = remoteEnd + 1;
    here = localEnd + 1;
  }
  return [...merged, ...remote.slice(there), ...local.slice(here)];
}

function orderedChildren(base?: readonly string[], local?: readonly string[], remote?: readonly string[]): readonly string[] | undefined {
  const before = base ?? [];
  // Independent insertions at the end have one deterministic order. Reorders are never guessed.
  if (local && remote && isAppend(before, local) && isAppend(before, remote)) {
    return [...before, ...mergeAppends(local.slice(before.length), remote.slice(before.length))];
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

function mergeNode(base?: CanvasNode, local?: CanvasNode, remote?: CanvasNode): CanvasNode | undefined {
  if (!base || !local || !remote) return merge(base, local, remote);
  const { children: before, ...saved } = base;
  const { children: edited, ...draft } = local;
  const { children: incoming, ...current } = remote;
  const children = orderedChildren(before, edited, incoming);
  return { ...mergeRecord(saved, draft, current), ...(children ? { children } : {}) };
}

function mergeNodes(base: CanvasDocument, local: CanvasDocument, remote: CanvasDocument): readonly CanvasNode[] {
  const index = (document: CanvasDocument): Map<string, CanvasNode> => new Map(document.nodes.map(node => [node.id, node]));
  const [before, draft, current] = [index(base), index(local), index(remote)];
  const ids = new Set([...current.keys(), ...draft.keys(), ...before.keys()]);
  return [...ids].flatMap(id => mergeNode(before.get(id), draft.get(id), current.get(id)) ?? []);
}

function rebaseDocument({ base, local, remote }: {
  base: CanvasDocument; local: CanvasDocument; remote: CanvasDocument;
}): CanvasDocument {
  const { nodes: _before, ...saved } = base;
  const { nodes: _edited, ...draft } = local;
  const { nodes: _incoming, ...current } = remote;
  return { ...mergeRecord(saved, draft, current), nodes: mergeNodes(base, local, remote) };
}

export function rebaseCanvas({ base, local, remote, catalog }: {
  readonly base: CanvasDocument; readonly local: CanvasDocument; readonly remote: CanvasDocument; readonly catalog: CanvasCatalog;
}): CanvasResult {
  for (const value of [base, local, remote]) {
    const validated = validateCanvas({ value, catalog });
    if (!validated.ok) return validated;
  }
  try {
    return validateCanvas({ value: rebaseDocument({ base, local, remote }), catalog });
  } catch (error) {
    if (error instanceof ConcurrentCanvasEdit) return canvasFailure('conflict');
    throw error;
  }
}
