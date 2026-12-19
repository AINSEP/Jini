import type { CanvasSnapshot } from '../contracts.js';
import { layoutEdit } from './layout-edit.js';
import type { BoardSceneElement } from './ports.js';
import { projectBoard } from './scene.js';

type Scene = readonly BoardSceneElement[];

function positions(board: CanvasSnapshot): ReadonlyMap<string, string> {
  return new Map([...board.screens, ...board.items].map(row => [row.id, JSON.stringify([
    'kind' in row ? row.kind : 'screen', row.x, row.y, row.width, row.height, row.scale ?? 1,
  ])]));
}

/** Three-way layout merge. Only locally touched geometry needs to match. Drawing is
 * one ordered value because its save replaces the entire collection, including deletions. */
export function rebaseLayout({ base, board, scene }: {
  base: CanvasSnapshot; board: CanvasSnapshot; scene: Scene;
}): Scene | undefined {
  if (base.id !== board.id || board.revision <= base.revision) return undefined;
  const edit = layoutEdit({ board: base, scene });
  const latest = projectBoard({ board });
  if (!edit) return latest;
  const before = positions(base);
  const after = positions(board);
  const moved = new Set(edit.items.map(item => item.id));
  for (const id of moved) if (before.get(id) !== after.get(id)) return undefined;
  const original = JSON.stringify(base.drawing);
  const drew = JSON.stringify(edit.drawing) !== original;
  if (drew && JSON.stringify(board.drawing) !== original) return undefined;
  const local = new Map(scene.map(row => [row.id, row]));
  const merged = latest.flatMap(row => {
    if (row.kind === 'drawing' && drew) return [];
    const item = local.get(row.id);
    if (!item || !moved.has(row.id)) return [row];
    return [{ ...row, x: item.x, y: item.y, width: item.width, height: item.height }];
  });
  return drew ? [...merged, ...scene.filter(row => row.kind === 'drawing')] : merged;
}
