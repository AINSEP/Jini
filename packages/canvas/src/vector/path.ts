import type { CanvasVectorItem, CanvasVectorPath } from '../contracts.js';
import { choice, diagnosticLabel, fieldError, id, number, only, record, rejectInput } from '../commands/input.js';

export const positionLimits = { min: -100_000, max: 100_000 };
export const scaleLimits = { min: 0.2, max: 4 };
export const sizeLimits = { min: 1, max: 100_000 };
const MAX_PATH_LENGTH = 16_000;
const MAX_SEGMENTS = 512;

const coordinate = String.raw`[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?`;
const separator = String.raw`(?:[ \t\r\n]*,[ \t\r\n]*|[ \t\r\n]+)`;
const arity = { M: 2, L: 2, C: 6, Z: 0 };
// Closing draws a segment. Moving the pen leaves it unchanged.
const segmentCost = { M: 0, L: 1, C: 1, Z: 1 };

function pathError(itemId: string): never {
  return rejectInput('canvas.vector.path', `${diagnosticLabel(itemId)} must contain a bounded closed M/L/C/Z path.`);
}

function pathData(value: unknown, itemId: string): string {
  // Cap the raw length before tokenizing even if the excess is whitespace.
  if (typeof value !== 'string' || value.length > MAX_PATH_LENGTH) pathError(itemId);
  return value;
}

function coordinates(d: string, offset: number, count: number, itemId: string): number {
  const pattern = new RegExp(`[ \\t\\r\\n]*${coordinate}(?:${separator}${coordinate}){${count - 1}}`, 'y');
  pattern.lastIndex = offset;
  const match = pattern.exec(d);
  // A sticky match prevents a malformed operand from being silently skipped.
  if (!match || match[0].trim().split(/[\s,]+/u).some(token => !Number.isFinite(Number(token)))) pathError(itemId);
  return pattern.lastIndex;
}

type Contour = 'closed' | 'started' | 'drawn';

function nextContour(contour: Contour, command: keyof typeof arity, itemId: string): Contour {
  // Each contour must begin with a move, draw at least one segment, and close explicitly.
  if (command === 'M' && contour === 'closed') return 'started';
  if (command === 'Z' && contour === 'drawn') return 'closed';
  if ((command === 'L' || command === 'C') && contour !== 'closed') return 'drawn';
  return pathError(itemId);
}

function validatePath(d: string, itemId: string): void {
  const whitespace = /[ \t\r\n]*/y;
  let contour: Contour = 'closed';
  let segments = 0;
  let offset = 0;
  while (offset < d.length) {
    whitespace.lastIndex = offset;
    whitespace.exec(d);
    offset = whitespace.lastIndex;
    if (offset === d.length) break;
    const command = d[offset] as keyof typeof arity;
    offset++;
    // Reject implicit repeated commands and any syntax outside the canonical subset.
    if (!Object.hasOwn(arity, command)) pathError(itemId);
    contour = nextContour(contour, command, itemId);
    const count = arity[command];
    if (count) offset = coordinates(d, offset, count, itemId);
    // Bound the work of every subsequent geometry operation on this record.
    segments += segmentCost[command];
    if (segments > MAX_SEGMENTS) {
      fieldError('path.d', 'at most 512 segments', 'Vector path exceeds the segment limit.');
    }
  }
  if (contour !== 'closed' || segments === 0) pathError(itemId);
}

function readPath(value: unknown, itemId: string): CanvasVectorPath {
  const path = record(value, 'path');
  only(path, ['d', 'fillRule', 'viewWidth', 'viewHeight']);
  const d = pathData(path.d, itemId);
  validatePath(d, itemId);
  return {
    d, fillRule: choice(path, 'fillRule', ['nonzero', 'evenodd']),
    viewWidth: number(path, 'viewWidth', sizeLimits), viewHeight: number(path, 'viewHeight', sizeLimits),
  };
}

function paint(value: unknown, field: string): CanvasVectorItem['fill'] {
  if (value === 'none') return value;
  // Fixed paints prevent a stored SVG reference from requesting external content.
  if (typeof value !== 'string' || !/^#[0-9a-f]{6}$/iu.test(value)) {
    fieldError(field, 'a six-digit hex color or none', 'Invalid vector paint.');
  }
  return value as `#${string}`;
}

export function readVectorItem(value: unknown): CanvasVectorItem {
  const item = record(value, 'item');
  only(item, ['id', 'kind', 'x', 'y', 'width', 'height', 'scale', 'path', 'fill', 'stroke']);
  const itemId = id(item, 'id');
  return {
    id: itemId,
    kind: choice(item, 'kind', ['vector']),
    x: number(item, 'x', positionLimits), y: number(item, 'y', positionLimits),
    width: number(item, 'width', sizeLimits), height: number(item, 'height', sizeLimits),
    ...(item.scale === undefined ? {} : { scale: number(item, 'scale', scaleLimits) }),
    path: readPath(item.path, itemId),
    fill: paint(item.fill, 'fill'), stroke: paint(item.stroke, 'stroke'),
  };
}
