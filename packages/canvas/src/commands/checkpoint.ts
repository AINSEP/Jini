import type { CanvasChange, CanvasCheckpoint, CanvasSnapshot } from '../contracts.js';

type Entry = readonly [CanvasChange['kind'], string, unknown];

function stableEntries(board: CanvasSnapshot): readonly Entry[] {
  return [
    ...board.screens.map((row): Entry => ['screen', row.id, row]),
    ...board.hotspots.map((row): Entry => ['hotspot', row.id, row]),
    ...board.components.map((row): Entry => ['component', row.id, row]),
    ...board.instances.map((row): Entry => ['instance', JSON.stringify([row.screenId, row.handle]), row]),
    ...board.tokens.map((row): Entry => ['token', row.name, row]),
    ...board.items.map((row): Entry => ['item', row.id, row]),
    ...board.drawing.map((row): Entry => ['drawing', row.id, row]),
    ['flow', 'start', board.startScreenId],
  ];
}

function encoded(value: unknown): string | undefined {
  // Storage adapters need not preserve object key order. Array order remains meaningful.
  return JSON.stringify(value, (_key, item: unknown) => canonicalObject(item));
}

function canonicalObject(item: unknown): unknown {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
  return Object.fromEntries(Object.entries(item).sort(([left], [right]) => left.localeCompare(right)));
}

function key([kind, id]: Entry): string {
  return JSON.stringify([kind, id]);
}

export function diffCheckpoint({ before, after }: CanvasCheckpoint): readonly CanvasChange[] {
  const left = new Map(stableEntries(before).map(entry => [key(entry), entry]));
  const right = new Map(stableEntries(after).map(entry => [key(entry), entry]));
  const changes: CanvasChange[] = [];
  for (const [name, [kind, id, value]] of right) {
    const previous = left.get(name);
    if (!previous) changes.push({ kind, id, change: 'added' });
    else if (encoded(previous[2]) !== encoded(value)) changes.push({ kind, id, change: 'updated' });
  }
  for (const [name, [kind, id]] of left) {
    if (!right.has(name)) changes.push({ kind, id, change: 'removed' });
  }
  return changes;
}
