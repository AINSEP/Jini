import { CANVAS_ROOT, canvasFailure, type CanvasFailure, type CanvasNode } from './document.js';

type NodeIndex = ReadonlyMap<string, CanvasNode>;
type WalkResult = { readonly ok: true; readonly nodes: NodeIndex } | CanvasFailure;
interface WalkState {
  readonly nodes: NodeIndex;
  readonly visited: Set<string>;
  readonly path: Set<string>;
}

function walk(state: WalkState, id: string, depth: number): CanvasFailure | undefined {
  if (depth > 96) return canvasFailure('tree-too-deep', id);
  if (state.path.has(id)) return canvasFailure('cycle', id);
  if (state.visited.has(id)) return canvasFailure('multiple-parents', id);
  const node = state.nodes.get(id);
  if (!node) return canvasFailure('missing-child', id);
  state.path.add(id);
  state.visited.add(id);
  for (const child of node.children ?? []) {
    const invalid = walk(state, child, depth + 1);
    if (invalid) return invalid;
  }
  state.path.delete(id);
  return undefined;
}

export function indexCanvasTree(nodes: readonly CanvasNode[]): WalkResult {
  const byId = new Map<string, CanvasNode>();
  for (const node of nodes) {
    if (byId.has(node.id)) return canvasFailure('duplicate-id', node.id);
    byId.set(node.id, node);
  }

  if (!byId.has(CANVAS_ROOT)) return canvasFailure('missing-root');
  const state = { nodes: byId, visited: new Set<string>(), path: new Set<string>() };
  const invalid = walk(state, CANVAS_ROOT, 0);
  if (invalid) return invalid;
  const orphan = nodes.find(node => !state.visited.has(node.id));
  return orphan ? canvasFailure('unreachable-node', orphan.id) : { ok: true, nodes: byId };
}
