import type { BoardSceneElement } from './ports.js';

function signature(element: BoardSceneElement | undefined): string | undefined {
  if (!element) return undefined;
  return JSON.stringify(element);
}

function reconcileElement({ target, prior, live }: {
  target: BoardSceneElement; prior: BoardSceneElement | undefined; live: BoardSceneElement | undefined;
}): BoardSceneElement | undefined {
  if (signature(prior) !== signature(target)) return target;
  // A free-drawing deletion is local work. A host-owned card cannot be deleted from engine undo.
  if (!live && target.kind !== 'drawing') return target;
  return live;
}

export function reconcileBoard({ previous, next, local }: {
  previous: readonly BoardSceneElement[]; next: readonly BoardSceneElement[]; local: readonly BoardSceneElement[];
}): readonly BoardSceneElement[] {
  const prior = new Map(previous.map(row => [row.id, row]));
  const current = new Map(local.map(row => [row.id, row]));
  const authoritative = new Set(next.map(row => row.id));
  const managed = next.flatMap(target => {
    const row = reconcileElement({ target, prior: prior.get(target.id), live: current.get(target.id) });
    return row ? [row] : [];
  });
  const additions = local.filter(row => row.kind === 'drawing' && !prior.has(row.id) && !authoritative.has(row.id));
  const result = [...managed, ...additions];
  if (result.length === local.length && result.every((row, index) => row === local[index])) return local;
  return result;
}
