import type { Invocation } from '../command-dispatch.js';
import type { CanvasScreenInspection } from '../contracts.js';
import type { CanvasElement, CanvasSourceAnalysis, CanvasSourceNode } from '../ports.js';
import { readInlineStyle } from './inline-style.js';
import { diagnosticLabel, id, rejectInput } from './input.js';
import { elementsFor, screenById } from './screen.js';
import { tokenReadback } from './token.js';

interface AuthoredElement {
  readonly style: string;
  readonly ancestors: readonly string[];
  readonly ancestryComplete: boolean;
}

interface Address {
  readonly screenId: string;
  readonly handle: string;
}

function handleError({ screenId, handle }: Address, issue: 'missing' | 'duplicate' | 'unsafe'): never {
  const name = diagnosticLabel(handle);
  const screen = diagnosticLabel(screenId);
  const messages = {
    missing: 'Screen ' + screen + ' has no handle ' + name + '.',
    duplicate: 'Handle ' + name + ' occurs twice or more on ' + screen + '.',
    unsafe: 'Cannot safely inspect the source range of ' + name + ' on ' + screen + '.',
  };
  return rejectInput(`canvas.handle.${issue}`, messages[issue]);
}

function parsedAncestors(nodes: readonly CanvasSourceNode[], node: CanvasSourceNode): readonly string[] {
  const path: string[] = [];
  for (let parent = node.parent; parent !== null; parent = nodes[parent]!.parent) {
    const ancestor = nodes[parent]!.handle;
    if (ancestor !== undefined) path.push(ancestor);
  }
  return path.reverse();
}

function parsedElement(analysis: CanvasSourceAnalysis, address: Address): AuthoredElement {
  const [node, duplicate] = analysis.nodes.filter(row => row.handle === address.handle);
  if (!node) handleError(address, 'missing');
  if (duplicate) handleError(address, 'duplicate');
  // An implied or cloned node without an opening has no attributable authored style.
  if (!node.opening) handleError(address, 'unsafe');
  return {
    style: node.attributes.find(row => row.name === 'style' && !row.namespace)?.value ?? '',
    ancestors: parsedAncestors(analysis.nodes, node),
    ancestryComplete: true,
  };
}

function encloses(candidate: CanvasElement, target: CanvasElement, sourceLength: number): boolean {
  const inner = candidate.inner;
  // An explicit inner range is the scan-only proof of containment.
  return inner !== undefined && candidate.start >= 0 && candidate.start < candidate.openEnd
    && candidate.openEnd === inner.start && inner.end <= sourceLength
    && inner.start <= target.start && target.openEnd <= inner.end;
}

const attributeEntities: ReadonlyMap<string, string> = new Map([
  ['quot', '"'], ['apos', "'"], ['amp', '&'], ['lt', '<'], ['gt', '>'],
  ['semi', ';'], ['colon', ':'], ['lpar', '('], ['rpar', ')'], ['Tab', '\t'], ['NewLine', '\n'],
]);

function scanStyle(source: string): string {
  return source.replace(/&(#(?:x[\da-f]+|\d+)|[a-z]+);/giu, (original, entity: string) => {
    if (!entity.startsWith('#')) return attributeEntities.get(entity) ?? original;
    const hex = entity[1]?.toLowerCase() === 'x';
    const point = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
    // Reject code points HTML cannot decode as themselves.
    return point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff) ? String.fromCodePoint(point) : '\ufffd';
  });
}

function scannedElement(elements: readonly CanvasElement[], address: Address, sourceLength: number): AuthoredElement {
  const target = elements.find(row => row.handle === address.handle);
  if (!target) handleError(address, 'missing');
  if (target.start < 0 || target.start >= target.openEnd || target.openEnd > sourceLength) handleError(address, 'unsafe');
  return {
    style: scanStyle(target.style?.value ?? ''),
    ancestors: elements.filter(row => encloses(row, target, sourceLength))
      .sort((left, right) => left.start - right.start).map(row => row.handle),
    ancestryComplete: false,
  };
}

export function inspectScreen({ board, dependencies, input, context }: Invocation): CanvasScreenInspection {
  context.signal.throwIfAborted();
  const screenId = id(input, 'screenId');
  const handle = id(input, 'handle');
  const address = { screenId, handle };
  const screen = screenById({ board, screenId });
  const { html } = dependencies;
  const authored = html.analyze ? parsedElement(html.analyze({ html: screen.html }), address)
    : scannedElement(elementsFor({ screen, html }), address, screen.html.length);
  const declarations = readInlineStyle(authored.style);
  const instance = board.instances.find(row => row.screenId === screenId && row.handle === handle);
  // TODO(job 06): Add revision-bound computed measurements when the host binds the measurement port.
  return {
    revision: board.revision, screenId, handle, declarations,
    ancestors: authored.ancestors, ancestryComplete: authored.ancestryComplete,
    ...tokenReadback(declarations, board.tokens),
    ...(instance ? { instance } : {}),
  };
}
