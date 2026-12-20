import { isAbortError } from '@jini-ai/core/text';
import type { Invocation } from '../command-dispatch.js';
import type { CanvasMeasurement, CanvasScreenInspection } from '../contracts.js';
import type { CanvasElement, CanvasSourceAnalysis, CanvasSourceNode } from '../ports.js';
import { maxMeasuredStyleLength, measuredProperties } from '../ports.js';
import { readBoard, assertRevision } from './export.js';
import { decodeStyleAttribute, readInlineStyle } from './inline-style.js';
import { CanvasInputError, diagnosticLabel, id, rejectInput } from './input.js';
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

function scannedElement(elements: readonly CanvasElement[], address: Address, sourceLength: number): AuthoredElement {
  const target = elements.find(row => row.handle === address.handle);
  if (!target) handleError(address, 'missing');
  if (target.start < 0 || target.start >= target.openEnd || target.openEnd > sourceLength) handleError(address, 'unsafe');
  return {
    style: decodeStyleAttribute(target.style?.value ?? ''),
    ancestors: elements.filter(row => encloses(row, target, sourceLength))
      .sort((left, right) => left.start - right.start).map(row => row.handle),
    ancestryComplete: false,
  };
}

function authoredInspection({ board, dependencies, input, context, turn }: Invocation): Omit<CanvasScreenInspection, 'computed' | 'measurementCoverage'> {
  context.signal.throwIfAborted();
  // A store lookup must return the same board the executor authorized.
  assertBoardIdentity(board.id, turn.boardId);
  const screenId = id(input, 'screenId');
  const handle = id(input, 'handle');
  const address = { screenId, handle };
  const screen = screenById({ board, screenId });
  const { html } = dependencies;
  const authored = html.analyze ? parsedElement(html.analyze({ html: screen.html }), address)
    : scannedElement(elementsFor({ screen, html }), address, screen.html.length);
  const declarations = readInlineStyle(authored.style);
  const instance = board.instances.find(row => row.screenId === screenId && row.handle === handle);
  return {
    revision: board.revision, screenId, handle, declarations,
    ancestors: authored.ancestors, ancestryComplete: authored.ancestryComplete,
    ...tokenReadback(declarations, board.tokens),
    ...(instance ? { instance } : {}),
  };
}


function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validBox(box: unknown): box is CanvasMeasurement['box'] {
  if (!isRecord(box) || Object.keys(box).length !== 4) return false;
  const { x, y, width, height } = box;
  return [x, y, width, height].every(Number.isFinite) && Number(width) >= 0 && Number(height) >= 0;
}

function validStyles(styles: unknown): styles is CanvasMeasurement['styles'] {
  if (!isRecord(styles) || Object.keys(styles).length > measuredProperties.size) return false;
  return Object.entries(styles).every(([property, value]) =>
    measuredProperties.has(property) && typeof value === 'string' && value.length <= maxMeasuredStyleLength);
}

function invalidMeasurement(field: string): never {
  throw new MeasurementError('canvas.port.invalid', `measure returned invalid ${field}.`);
}

class MeasurementError extends Error {
  constructor(readonly code: 'canvas.port.invalid' | 'canvas.port.failed', message: string, options?: ErrorOptions) {
    super(`${message} Details: ${code}`, options);
  }
}

function validateMeasurement(row: unknown, pending: Set<string>): CanvasMeasurement {
  // Deleting the expected handle also catches duplicate and unsolicited rows.
  if (!isRecord(row) || Object.keys(row).length !== 3 || typeof row.handle !== 'string' || !pending.delete(row.handle)) {
    invalidMeasurement('row handle');
  }
  const handle = row.handle;
  if (!validBox(row.box)) invalidMeasurement('box');
  if (!validStyles(row.styles)) invalidMeasurement('styles');
  const { x, y, width, height } = row.box;
  return { handle, box: { x, y, width, height }, styles: { ...row.styles } };
}

export function assertBoardIdentity(actual: string, expected: string): void {
  // A revision can also exist on a different board.
  if (actual !== expected) rejectInput('canvas.revision.stale', `Board ${diagnosticLabel(expected)} changed. Read its revision again.`);
}

async function assertPinned({ board, dependencies, context: { signal } }: Invocation): Promise<void> {
  const current = await readBoard({ dependencies, boardId: board.id, signal });
  assertBoardIdentity(current.id, board.id);
  assertRevision({ board: current, expected: board.revision });
}

const measurementInputCodes: ReadonlySet<string> = new Set([
  'canvas.document.stale', 'canvas.document.timeout', 'canvas.document.unsafe',
  'canvas.handle.missing', 'canvas.handle.duplicate', 'canvas.measure.limit',
]);

export async function measureScreen(
  invocation: Invocation, screenId: string, handles: readonly string[], operation: 'screen inspection' | 'screen layout',
): Promise<ReadonlyMap<string, CanvasMeasurement>> {
  // Keep the browser budget bounded and avoid opening a frame for an empty screen.
  if (handles.length > 500) rejectInput('canvas.measure.limit', `Select at most 500 handles on ${diagnosticLabel(screenId)}.`);
  if (handles.length === 0) return new Map();
  const { board, dependencies, turn, context: { signal } } = invocation;
  await assertPinned(invocation);
  let rows: unknown;
  try {
    rows = await dependencies.measure!.measure({ board, principal: turn.principal, screenId, handles: [...handles] }, { signal });
  } catch (cause) {
    // Preserve cancellation and the browser adapter's actionable document or handle diagnostics.
    signal.throwIfAborted();
    if (isAbortError({ error: cause })) throw cause;
    if (cause instanceof CanvasInputError && measurementInputCodes.has(cause.code)) throw cause;
    throw new MeasurementError('canvas.port.failed', `measure could not complete ${operation}.`, { cause });
  }
  await assertPinned(invocation);
  // Equal cardinality and unique requested handles guarantee complete results.
  if (!Array.isArray(rows) || rows.length !== handles.length) invalidMeasurement('row count');
  const pending = new Set(handles);
  return new Map(Array.from(rows, row => {
    const measurement = validateMeasurement(row, pending);
    return [measurement.handle, measurement];
  }));
}

export async function inspectScreen(invocation: Invocation): Promise<CanvasScreenInspection> {
  const authored = authoredInspection(invocation);
  // Scan-only hosts still get the authored inspection and explicit measurement coverage.
  if (!invocation.dependencies.measure) return { ...authored, measurementCoverage: 'unbound' };
  // Inspection requests one handle, so both a missing and a duplicate row violate cardinality.
  const results = await measureScreen(invocation, authored.screenId, [authored.handle], 'screen inspection');
  const computed = results.get(authored.handle)!;
  return { ...authored, measurementCoverage: 'computed', computed };
}
