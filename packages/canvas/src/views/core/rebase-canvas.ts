import { canvasFailure, type CanvasCatalog, type CanvasDocument, type CanvasNode, type CanvasResult } from './document.js';
import { equalValue, recordValue } from './structural-equality.js';
import { validateCanvas } from './validate.js';

class ConcurrentCanvasEdit extends Error {}

function merge<T>(base: T, local: T, remote: T): T {
  if (equalValue(local, base)) return remote;
  if (equalValue(remote, base) || equalValue(remote, local)) return local;
  throw new ConcurrentCanvasEdit('Concurrent changes to a Canvas field');
}

function isAppend(before: readonly string[], after: readonly string[]): boolean {
  return before.every((id, index) => after[index] === id);
}

function orderedChildren(base?: readonly string[], local?: readonly string[], remote?: readonly string[]): readonly string[] | undefined {
  const before = base ?? [];
  // Independent insertions at the end have one deterministic order. Reorders are never guessed.
  if (local && remote && isAppend(before, local) && isAppend(before, remote)) {
    return [...new Set([...remote, ...local.slice(before.length)])];
  }
  return merge(base, local, remote);
}

function mergeValue(base: unknown, local: unknown, remote: unknown): unknown {
  if (recordValue(base) && recordValue(local) && recordValue(remote)) return mergeRecord(base, local, remote);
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
