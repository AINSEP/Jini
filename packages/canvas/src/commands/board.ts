import { orFallbackSync } from '@jini-ai/core/errors/idioms';
import type { CanvasDrawingElement, CanvasPosition, CanvasScreen, CanvasSnapshot, CanvasVectorItem } from '../contracts.js';
import { diagnosticLabel, fieldError, id, invalid, number, only, record, rejectInput, type Input } from './input.js';
import { readVectorItem, positionLimits as position, scaleLimits, sizeLimits } from '../vector/path.js';

export interface BoardArrangement extends CanvasPosition {
  readonly id: string;
  readonly width?: number;
  readonly height?: number;
}

const MAX_DRAWING_ELEMENTS = 2_000;
const MAX_DRAWING_BYTES = 450_000;
const drawingTypes: ReadonlySet<string> = new Set(['rectangle', 'diamond', 'ellipse', 'arrow', 'line', 'freedraw', 'text', 'frame', 'image']);

function boardIdReserved(board: CanvasSnapshot, key: string): boolean {
  return [...board.screens, ...board.items, ...board.drawing, ...(board.screenTrash ?? [])].some(row => row.id === key);
}

// TODO(row 36): Route normalized creation through this planner and the existing board CAS.
export function appendVectorItem({ board, item }: { board: CanvasSnapshot; item: unknown }): CanvasSnapshot {
  // Vectors spend a separate quota so adding paths cannot consume a sketch's remaining marks.
  if (board.items.filter(row => row.kind === 'vector').length >= 250) {
    fieldError('items', 'at most 250 vectors', 'This board already has 250 vectors.');
  }
  const vector: CanvasVectorItem = readVectorItem(item);
  // A new vector must get a new checkpoint identity across all board-owned records.
  if (boardIdReserved(board, vector.id)) {
    rejectInput('canvas.vector.id', `Result ID ${diagnosticLabel(vector.id)} is reserved.`);
  }
  return { ...board, items: [...board.items, vector] };
}

function arrangement(value: unknown): BoardArrangement {
  const input = record(value);
  only(input, ['id', 'x', 'y', 'scale', 'width', 'height']);
  const scale = input.scale === undefined ? {} : { scale: number(input, 'scale', scaleLimits) };
  const width = input.width === undefined ? {} : { width: number(input, 'width', sizeLimits) };
  const height = input.height === undefined ? {} : { height: number(input, 'height', sizeLimits) };
  return { id: id(input, 'id'), x: number(input, 'x', position), y: number(input, 'y', position), ...scale, ...width, ...height };
}

function validArrangement(value: unknown, limit: number): readonly BoardArrangement[] {
  if (!Array.isArray(value) || value.length > limit) invalid('Too many board items in one arrangement.');
  const items = value.map(arrangement);
  if (new Set(items.map(item => item.id)).size !== items.length) invalid('Each arranged item ID must be unique.');
  return items;
}

function moved<T extends CanvasPosition & { id: string; width: number; height: number }>({ row, arrangements }: {
  row: T; arrangements: ReadonlyMap<string, BoardArrangement>;
}): T {
  const next = arrangements.get(row.id);
  if (!next) return row;
  const updated = { ...row, ...next };
  if (updated.x === row.x && updated.y === row.y && updated.scale === row.scale && updated.width === row.width && updated.height === row.height) return row;
  return updated;
}

function arrangementMap({ board, items }: { board: CanvasSnapshot; items: readonly BoardArrangement[] }): ReadonlyMap<string, BoardArrangement> {
  const ids = new Set([...board.screens, ...board.items].map(item => item.id));
  if (items.some(item => !ids.has(item.id))) invalid('One or more arranged items are not on this board.');
  return new Map(items.map(item => [item.id, item]));
}

export function arrangeBoard({ board, input }: { board: CanvasSnapshot; input: Input }): CanvasSnapshot {
  const items = validArrangement(input.items, 100);
  if (items.length === 0) invalid('Supply at least one board item to arrange.');
  return arrangeItems({ board, items });
}

function arrangeItems({ board, items }: { board: CanvasSnapshot; items: readonly BoardArrangement[] }): CanvasSnapshot {
  const arrangements = arrangementMap({ board, items });
  const screens = board.screens.map(row => moved({ row, arrangements }));
  const next = board.items.map(row => moved({ row, arrangements }));
  const unchanged = screens.every((row, index) => row === board.screens[index]) && next.every((row, index) => row === board.items[index]);
  return unchanged ? board : { ...board, screens, items: next };
}

function drawingElement(value: unknown): CanvasDrawingElement {
  const item = record(value);
  const type = id(item, 'type');
  if (!drawingTypes.has(type)) invalid('Unsupported persisted drawing element.');
  if (item.isDeleted !== undefined && typeof item.isDeleted !== 'boolean') invalid('Invalid drawing deletion marker.');
  const version = number(item, 'version', { min: 0, max: Number.MAX_SAFE_INTEGER, integer: true });
  return { ...item, id: id(item, 'id'), type, x: number(item, 'x', position), y: number(item, 'y', position), version };
}

function drawingPayload(value: unknown): string {
  // Validate the exact persisted JSON, not the caller's object graph, which may contain cycles.
  const serialized = orFallbackSync({ work: () => JSON.stringify(value), fallback: undefined, step: 'canvas.drawing.serialize' });
  if (serialized === undefined) invalid('Drawing data must be JSON serializable.');
  return serialized;
}

function drawing(value: unknown): readonly CanvasDrawingElement[] {
  if (!Array.isArray(value) || value.length > MAX_DRAWING_ELEMENTS) invalid('The drawing has too many elements.');
  const raw = drawingPayload(value);
  // Measure bytes without pulling browser-only TextEncoder into the headless entry.
  if (raw.length > MAX_DRAWING_BYTES || encodeURIComponent(raw).replace(/%[\dA-F]{2}/gu, 'x').length > MAX_DRAWING_BYTES) {
    invalid('The drawing is too large to save.');
  }
  const elements = (JSON.parse(raw) as unknown[]).map(drawingElement);
  if (new Set(elements.map(item => item.id)).size !== elements.length) invalid('Drawing IDs must be unique.');
  return elements;
}

function currentDrawing({ board, incoming }: { board: CanvasSnapshot; incoming: readonly CanvasDrawingElement[] }): readonly CanvasDrawingElement[] {
  const owned = new Set([...board.screens, ...board.items].map(item => item.id));
  const prior = new Map(board.drawing.map(item => [item.id, item]));
  if (incoming.some(item => owned.has(item.id))) invalid('A drawing cannot replace a host-owned board item.');
  return incoming.map(item => {
    const old = prior.get(item.id);
    return old && old.version > item.version ? old : item;
  }).filter(item => !item.isDeleted);
}

export function saveBoardLayout({ board, input }: { board: CanvasSnapshot; input: Input }): CanvasSnapshot {
  const items = validArrangement(input.items, 100);
  const next = arrangeItems({ board, items });
  const elements = currentDrawing({ board, incoming: drawing(input.drawing) });
  if (JSON.stringify(elements) === JSON.stringify(board.drawing)) return next;
  return { ...next, drawing: elements };
}

const copyGap = 32;

function scaledBounds(item: CanvasScreen | CanvasSnapshot['items'][number]) {
  const scale = item.scale ?? 1;
  return { x: item.x, y: item.y, width: item.width * scale, height: item.height * scale };
}

export function positionBesideScreen(board: CanvasSnapshot, source: CanvasScreen): CanvasPosition {
  const frame = scaledBounds(source);
  const blocked = [...board.screens, ...board.items].map(scaledBounds)
    .filter(item => item.y < frame.y + frame.height && item.y + item.height > frame.y)
    .map(item => ({ left: item.x - frame.width - copyGap, right: item.x + item.width + copyGap }))
    .sort((a, b) => a.left - b.left);

  // A candidate x can touch either endpoint. The interval interior violates the gap.
  let right = frame.x + frame.width + copyGap;
  for (const interval of blocked) {
    if (interval.left < right && right < interval.right) right = interval.right;
  }
  // Keep copies on the source row and try the other side when right runs out of space.
  if (right <= position.max) return { x: right, y: source.y };
  let left = frame.x - frame.width - copyGap;
  for (const interval of blocked.sort((a, b) => b.right - a.right)) {
    if (interval.left < left && left < interval.right) left = interval.left;
  }
  if (left >= position.min) return { x: left, y: source.y };
  return rejectInput('canvas.screen.space', `No free position remains beside ${diagnosticLabel(source.id)}.`);
}
