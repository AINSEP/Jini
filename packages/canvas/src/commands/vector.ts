import type { CanvasBoardItem, CanvasSnapshot, CanvasVectorPath } from '../contracts.js';
import type { CanvasSignal } from '../ports.js';
import type { CanvasPathOpsPort } from '../vector/ports.js';
import { choice, id, invalid, number, string, type Input } from './input.js';

const position = { min: -100_000, max: 100_000 };
const sizeLimits = { min: 1, max: 100_000 };
const MAX_BOOLEAN_OPERANDS = 8;
const pathData = /^[\sMmZzLlHhVvCcSsQqTtAa0-9eE+.,-]+$/u;

export interface VectorMutation {
  readonly board: CanvasSnapshot;
  readonly input: Input;
  readonly pathOps?: CanvasPathOpsPort | undefined;
  readonly signal?: CanvasSignal | undefined;
}

function owned(board: CanvasSnapshot, itemId: string): boolean {
  return [...board.screens, ...board.items, ...board.drawing].some(row => row.id === itemId);
}

function vectorPath(input: Input): CanvasVectorPath {
  const d = string(input, 'd').trim();
  if (!d || !pathData.test(d) || !/[Mm]/u.test(d)) {
    invalid('Enter SVG path data for the vector, starting with a move command. Details: CANVAS_VECTOR_PATH_INVALID');
  }
  const fillRule = input.fillRule === undefined ? 'nonzero' : choice(input, 'fillRule', ['nonzero', 'evenodd'] as const);
  return { d, fillRule };
}

function paint(input: Input): Pick<CanvasBoardItem, 'fill' | 'stroke'> {
  return {
    ...(input.fill === undefined ? {} : { fill: string(input, 'fill') }),
    ...(input.stroke === undefined ? {} : { stroke: string(input, 'stroke') }),
  };
}

export function createVector({ board, input }: VectorMutation): CanvasSnapshot {
  const itemId = id(input, 'itemId');
  if (owned(board, itemId)) invalid('An item with this identifier is already on the board. Details: CANVAS_VECTOR_ITEM_EXISTS');
  const item: CanvasBoardItem = {
    id: itemId,
    kind: 'vector',
    x: number(input, 'x', position),
    y: number(input, 'y', position),
    width: number(input, 'width', sizeLimits),
    height: number(input, 'height', sizeLimits),
    path: vectorPath(input),
    ...paint(input),
  };
  return { ...board, items: [...board.items, item] };
}

function operandIds(input: Input): readonly string[] {
  const value = input.itemIds;
  if (!Array.isArray(value) || value.length < 2 || value.length > MAX_BOOLEAN_OPERANDS) {
    invalid(`Boolean operations need between 2 and ${MAX_BOOLEAN_OPERANDS} vector operands. Details: CANVAS_VECTOR_OPERAND_COUNT`);
  }
  const ids = value.map(entry => id({ operand: entry }, 'operand'));
  if (new Set(ids).size !== ids.length) invalid('Each boolean operand ID must be unique. Details: CANVAS_VECTOR_OPERAND_DUPLICATE');
  return ids;
}

function vectorItem({ board, itemId }: { board: CanvasSnapshot; itemId: string }): CanvasBoardItem & { path: CanvasVectorPath } {
  const item = board.items.find(row => row.id === itemId);
  if (!item || item.kind !== 'vector' || !item.path) {
    invalid('Every boolean operand must be a vector item on this board. Details: CANVAS_VECTOR_OPERAND_INVALID');
  }
  return { ...item, path: item.path };
}

function requirePathOps(port: CanvasPathOpsPort | undefined): CanvasPathOpsPort {
  if (!port) invalid('This host has no vector path operations adapter. Details: CANVAS_PATH_OPS_UNAVAILABLE');
  return port;
}

function extent(item: CanvasBoardItem): { left: number; top: number; right: number; bottom: number } {
  const scale = item.scale ?? 1;
  return { left: item.x, top: item.y, right: item.x + item.width * scale, bottom: item.y + item.height * scale };
}

function bounds(items: readonly CanvasBoardItem[]): Pick<CanvasBoardItem, 'x' | 'y' | 'width' | 'height'> {
  const boxes = items.map(extent);
  const left = Math.min(...boxes.map(box => box.left));
  const top = Math.min(...boxes.map(box => box.top));
  const right = Math.max(...boxes.map(box => box.right));
  const bottom = Math.max(...boxes.map(box => box.bottom));
  return { x: left, y: top, width: Math.max(1, right - left), height: Math.max(1, bottom - top) };
}

function merged({ source, input }: { source: readonly CanvasBoardItem[]; input: Input }): Pick<CanvasBoardItem, 'fill' | 'stroke'> {
  const first = source[0];
  const inherited = {
    ...(first?.fill === undefined ? {} : { fill: first.fill }),
    ...(first?.stroke === undefined ? {} : { stroke: first.stroke }),
  };
  return { ...inherited, ...paint(input) };
}

function replaced({ items, operandIds, result }: {
  items: readonly CanvasBoardItem[]; operandIds: ReadonlySet<string>; result: CanvasBoardItem;
}): readonly CanvasBoardItem[] {
  const anchor = items.findIndex(row => operandIds.has(row.id));
  const next: CanvasBoardItem[] = [];
  items.forEach((row, index) => {
    if (index === anchor) next.push(result);
    if (!operandIds.has(row.id)) next.push(row);
  });
  return next;
}

export async function booleanVector({ board, input, pathOps: port, signal }: VectorMutation): Promise<CanvasSnapshot> {
  const itemIds = operandIds(input);
  const operation = choice(input, 'operation', ['union', 'subtract', 'intersect', 'exclude'] as const);
  const resultId = id(input, 'itemId');
  const source = itemIds.map(itemId => vectorItem({ board, itemId }));
  if (owned(board, resultId) && !itemIds.includes(resultId)) invalid('An item with this identifier is already on the board. Details: CANVAS_VECTOR_ITEM_EXISTS');
  const ops = requirePathOps(port);
  signal?.throwIfAborted();
  const path = await ops.combine({ operands: source.map(item => item.path), operation }, signal ? { signal } : {});
  signal?.throwIfAborted();
  const result: CanvasBoardItem = {
    id: resultId,
    kind: 'vector',
    ...bounds(source),
    path,
    ...merged({ source, input }),
  };
  return { ...board, items: replaced({ items: board.items, operandIds: new Set(itemIds), result }) };
}
