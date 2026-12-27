import type { CanvasSourceNode, CanvasSourceRange } from '../ports.js';
import { choice, id, rejectInput } from './input.js';
import type { Mutation } from './mutations.js';
import { assertComponentEdit, assertHostHtmlPatch, elementByHandle, elementsFor, replaceScreen, screenById } from './screen.js';

const positions = ['before', 'after', 'inside'] as const;
type Position = typeof positions[number];

function unsafe(): never {
  return rejectInput('canvas.handle.unsafe', 'These elements cannot be moved using their markup boundaries.');
}

function locatedNode(node: CanvasSourceNode | undefined, length: number) {
  if (!node?.opening || !node.outer || node.recovered || node.raw) unsafe();
  const { outer, opening } = node;
  if (outer.start !== opening.start || outer.start < 0 || outer.end > length || outer.end < opening.end) unsafe();
  return { ...node, opening, outer };
}

function insertionOffset({ outer, opening, inner }: ReturnType<typeof locatedNode>, position: Position): number {
  if (position === 'before') return outer.start;
  if (position === 'after') return outer.end;
  if (!inner || inner.end < opening.end || inner.end >= outer.end) unsafe();
  return inner.end;
}

function relocate(source: string, { start, end }: CanvasSourceRange, at: number): { markup: string; start: number } {
  const element = source.slice(start, end);
  const rest = source.slice(0, start) + source.slice(end);
  const offset = at > start ? at - element.length : at;
  return { markup: rest.slice(0, offset) + element + rest.slice(offset), start: offset };
}

function validatePlacement(nodes: readonly CanvasSourceNode[], expected: {
  handle: string; targetHandle: string; position: Position; start: number; length: number;
}, markupLength: number): void {
  const element = nodes.find(node => node.handle === expected.handle);
  const target = nodes.find(node => node.handle === expected.targetHandle);
  const { outer: moved, parent } = locatedNode(element, markupLength);
  const { outer: destination, parent: targetParent } = locatedNode(target, markupLength);
  const next = expected.position === 'inside' ? nodes.indexOf(target!) : targetParent;
  // Incompatible HTML contexts can discard the moved tag, reparent it or change its boundaries.
  if (parent !== next || moved.start !== expected.start || moved.end !== expected.start + expected.length) unsafe();
  if (expected.position === 'before' && moved.end !== destination.start) unsafe();
  if (expected.position === 'after' && moved.start !== destination.end) unsafe();
}

export function moveScreenElement({ board, input, html }: Mutation) {
  if (!html.analyze) rejectInput('canvas.port.missing', 'Bind source analysis to move elements by handle.');
  const screen = screenById({ board, screenId: id(input, 'screenId') });
  const handle = id(input, 'handle');
  const targetHandle = id(input, 'targetHandle');
  const position = choice(input, 'position', positions);
  const elements = elementsFor({ screen, html });
  const element = elementByHandle({ screen, html, handle, elements });
  elementByHandle({ screen, html, handle: targetHandle, elements });
  assertComponentEdit({ board, screen, elements, element, includeDescendants: true });
  const { nodes } = html.analyze({ html: screen.html });
  const { outer: moved } = locatedNode(nodes.find(node => node.handle === handle), screen.html.length);
  const target = locatedNode(nodes.find(node => node.handle === targetHandle), screen.html.length);
  if (target.outer.start >= moved.start && target.outer.start < moved.end) unsafe();
  const at = insertionOffset(target, position);
  if (at > moved.start && at < moved.end) unsafe();

  const { markup, start } = relocate(screen.html, moved, at);
  if (markup === screen.html) return board;
  validatePlacement(html.analyze({ html: markup }).nodes, { handle, targetHandle, position, start, length: moved.end - moved.start }, markup.length);
  const replacement = { ...screen, html: markup };
  elementsFor({ screen: replacement, html });
  assertHostHtmlPatch({ board, before: screen, after: replacement, html });
  return replaceScreen({ board, replacement });
}
