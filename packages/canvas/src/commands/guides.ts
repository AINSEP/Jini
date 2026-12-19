import type { CanvasGrid, CanvasGuide, CanvasSnapshot } from '../contracts.js';
import { id, invalid, record, type Input } from './input.js';
import { replaceScreen, screenById } from './screen.js';

const HEX_COLOR = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/iu;
const GRID_FIELDS: readonly string[] = ['id', 'kind', 'count', 'gutter', 'margin', 'offset', 'visible', 'color'];
const GUIDE_FIELDS: readonly string[] = ['id', 'axis', 'position', 'color'];

function list(value: unknown, { name, max }: { name: string; max: number }): readonly unknown[] {
  if (!Array.isArray(value))
    invalid(`Expected a list of ${name}. Details: ${name} must be an array with at most ${max} entries.`);
  if (value.length > max)
    invalid(`Too many ${name}. Details: ${name} has ${value.length} entries; the limit is ${max}.`);
  return value;
}

function hasControl(value: string): boolean {
  for (const character of value) {
    const code = character.charCodeAt(0);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function stableId(value: unknown, path: string): string {
  if (typeof value !== 'string' || !value || value.length > 300 || hasControl(value))
    invalid(`Expected a stable identifier. Details: ${path} must be a non-empty string of at most 300 characters without control characters.`);
  return value;
}

function bounded(value: unknown, { path, min, max, integer = false }: {
  path: string; min: number; max: number; integer?: boolean;
}): number {
  const shape = integer ? 'an integer' : 'a number';
  if (typeof value !== 'number' || !Number.isFinite(value))
    invalid(`Expected a finite number. Details: ${path} must be ${shape} between ${min} and ${max}.`);
  if (value < min || value > max || (integer && !Number.isSafeInteger(value)))
    invalid(`Value outside the allowed range. Details: ${path} must be ${shape} between ${min} and ${max}.`);
  return value;
}

function fields(item: Input, allowed: readonly string[], path: string, name: string): void {
  const extra = Object.keys(item).filter(key => !allowed.includes(key));
  if (extra.length) invalid(`Unexpected ${name} field. Details: ${path}.${extra[0]} is not supported; use ${allowed.join(', ')}.`);
}

function color(value: unknown, path: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !HEX_COLOR.test(value))
    invalid(`Expected a hexadecimal color. Details: ${path} must be #rgb, #rgba, #rrggbb or #rrggbbaa.`);
  return value;
}

function gridAt(value: unknown, index: number): CanvasGrid {
  const path = `grids[${index}]`;
  const item = record(value);
  fields(item, GRID_FIELDS, path, 'layout grid');
  if (item.kind !== 'columns' && item.kind !== 'rows' && item.kind !== 'grid')
    invalid(`Unsupported layout grid kind. Details: ${path}.kind must be columns, rows or grid.`);
  if (item.visible !== undefined && typeof item.visible !== 'boolean')
    invalid(`Expected a boolean grid visibility. Details: ${path}.visible must be true or false.`);
  const offset = item.offset === undefined ? undefined : bounded(item.offset, { path: `${path}.offset`, min: -10_000, max: 10_000 });
  const fill = color(item.color, `${path}.color`);
  return {
    id: stableId(item.id, `${path}.id`),
    kind: item.kind,
    count: bounded(item.count, { path: `${path}.count`, min: 1, max: 64, integer: true }),
    gutter: bounded(item.gutter, { path: `${path}.gutter`, min: 0, max: 1_000 }),
    margin: bounded(item.margin, { path: `${path}.margin`, min: 0, max: 10_000 }),
    ...(offset === undefined ? {} : { offset }),
    ...(item.visible === undefined ? {} : { visible: item.visible }),
    ...(fill === undefined ? {} : { color: fill }),
  };
}

function guideAt(value: unknown, index: number): CanvasGuide {
  const path = `guides[${index}]`;
  const item = record(value);
  fields(item, GUIDE_FIELDS, path, 'guide');
  if (item.axis !== 'x' && item.axis !== 'y')
    invalid(`Unsupported guide axis. Details: ${path}.axis must be x or y.`);
  const fill = color(item.color, `${path}.color`);
  return {
    id: stableId(item.id, `${path}.id`),
    axis: item.axis,
    position: bounded(item.position, { path: `${path}.position`, min: -1_000_000, max: 1_000_000 }),
    ...(fill === undefined ? {} : { color: fill }),
  };
}

function unique(rows: readonly { readonly id: string }[], name: string): void {
  const seen = new Set<string>();
  for (const row of rows) {
    if (seen.has(row.id))
      invalid(`Duplicate ${name} identifier. Details: ${row.id} appears more than once; identifiers must be unique.`);
    seen.add(row.id);
  }
}

export function setGrid({ board, input }: { board: CanvasSnapshot; input: Input }): CanvasSnapshot {
  const screen = screenById({ board, screenId: id(input, 'screenId') });
  const grids = list(input.grids, { name: 'layout grids', max: 8 }).map(gridAt);
  unique(grids, 'layout grid');
  return replaceScreen({ board, replacement: { ...screen, grids } });
}

export function setGuides({ board, input }: { board: CanvasSnapshot; input: Input }): CanvasSnapshot {
  const screen = screenById({ board, screenId: id(input, 'screenId') });
  const guides = list(input.guides, { name: 'guides', max: 200 }).map(guideAt);
  unique(guides, 'guide');
  return replaceScreen({ board, replacement: { ...screen, guides } });
}
