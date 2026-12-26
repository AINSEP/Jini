import {
  canvasFailure, canvasRootId,
  type CanvasCatalog, type CanvasDocument, type CanvasJsonObject, type CanvasNode, type CanvasResult,
} from './document.js';
import { validateCanvas } from './validate.js';

export type CanvasEdit =
  | { readonly kind: 'insert'; readonly parentId: string; readonly node: CanvasNode; readonly descendants?: readonly CanvasNode[] }
  | { readonly kind: 'move'; readonly id: string; readonly parentId: string; readonly index: number }
  | { readonly kind: 'remove'; readonly id: string }
  | { readonly kind: 'configure'; readonly id: string; readonly props: CanvasJsonObject; readonly label?: string | undefined }
  | { readonly kind: 'title'; readonly title: string };

export function canvasParent({ document, id }: { document: CanvasDocument; id: string }): CanvasNode | undefined {
  return document.nodes.find(node => node.children?.includes(id));
}

function subtree(document: CanvasDocument, root: string): ReadonlySet<string> {
  const nodes = new Map(document.nodes.map(node => [node.id, node]));
  const found = new Set<string>();
  const queue = [root];
  for (const id of queue) {
    if (found.has(id)) continue;
    found.add(id);
    queue.push(...nodes.get(id)?.children ?? []);
  }
  return found;
}

function insert(document: CanvasDocument, edit: Extract<CanvasEdit, { kind: 'insert' }>): CanvasDocument | undefined {
  if (!document.nodes.some(node => node.id === edit.parentId)) return undefined;
  const branches = document.nodes.map(node => node.id === edit.parentId
    ? { ...node, children: [...node.children ?? [], edit.node.id] } : node);
  return { ...document, nodes: [...branches, edit.node, ...edit.descendants ?? []] };
}

function remove(document: CanvasDocument, id: string): CanvasDocument | undefined {
  const parent = canvasParent({ document, id });
  if (!parent) return undefined;
  const removed = subtree(document, id);
  const nodes = document.nodes.filter(node => !removed.has(node.id)).map(node => node.id === parent.id
    ? { ...node, children: node.children?.filter(child => child !== id) } : node);
  return { ...document, nodes };
}

function move(document: CanvasDocument, { id, parentId, index }: Extract<CanvasEdit, { kind: 'move' }>): CanvasDocument | undefined {
  const current = canvasParent({ document, id });
  const target = document.nodes.find(node => node.id === parentId);
  if (!current || !target || subtree(document, id).has(parentId)) return undefined;
  const children = (target.children ?? []).filter(child => child !== id);
  if (!Number.isInteger(index) || index < 0 || index > children.length) return undefined;
  children.splice(index, 0, id);
  const nodes = document.nodes.map(node => {
    if (node.id === parentId) return { ...node, children };
    if (node.id === current.id) return { ...node, children: node.children?.filter(child => child !== id) };
    return node;
  });
  return { ...document, nodes };
}

function configure(document: CanvasDocument, { id, props, label }: Extract<CanvasEdit, { kind: 'configure' }>): CanvasDocument | undefined {
  if (!document.nodes.some(node => node.id === id)) return undefined;
  const nodes = document.nodes.map(node => {
    if (node.id !== id) return node;
    const { label: _old, ...rest } = node;
    return { ...rest, props, ...(label === undefined ? {} : { label }) };
  });
  return { ...document, nodes };
}

function applyEdit(document: CanvasDocument, edit: CanvasEdit): CanvasDocument | undefined {
  switch (edit.kind) {
    case 'insert': return insert(document, edit);
    case 'move': return move(document, edit);
    case 'remove': return edit.id === canvasRootId(document) ? undefined : remove(document, edit.id);
    case 'configure': return configure(document, edit);
    case 'title': return { ...document, title: edit.title };
  }
}

/** An editor command either returns a valid new snapshot or leaves its input unchanged. */
export function editCanvas({ document, edit, catalog }: {
  readonly document: CanvasDocument; readonly edit: CanvasEdit; readonly catalog: CanvasCatalog;
}): CanvasResult {
  const next = applyEdit(document, edit);
  return next ? validateCanvas({ value: next, catalog }) : canvasFailure('invalid-edit');
}
