import type { CanvasGrid, CanvasGuide, CanvasScreen, CanvasSnapshot } from '../contracts.js';
import { choice, diagnosticLabel, fieldError, id, number, record, rejectInput, type Input } from './input.js';
import type { Mutation } from './mutations.js';
import { replaceScreen, screenById } from './screen.js';

const prefix = 'Invalid screen overlay.';

function keys(row: Input, path: string, allowed: readonly string[]): void {
  const unexpected = Object.keys(row).find(key => !allowed.includes(key));
  if (unexpected !== undefined) fieldError(`${path}.${unexpected}`, 'a declared field', prefix);
}

function colorField(value: unknown, path: string): { color?: string } {
  if (value === undefined) return {};
  if (typeof value !== 'string' || value.length !== 7 || !/^#[0-9a-fA-F]{6}$/u.test(value)) {
    fieldError(path, 'a # followed by six hexadecimal digits', prefix);
  }
  return { color: value };
}

function visibility(value: unknown, path: string): { visible?: boolean } {
  if (value === undefined) return {};
  if (typeof value !== 'boolean') fieldError(path, 'a boolean', prefix);
  return { visible: value };
}

function integer(row: Input, path: string, key: string, min: number, max: number): number {
  const field = `${path}.${key}`;
  return number({ [field]: row[key] }, field, { min, max, integer: true });
}

function guide(row: Input, path: string): CanvasGuide {
  keys(row, path, ['id', 'axis', 'position', 'color']);
  const position = `${path}.position`;
  return {
    id: id({ [`${path}.id`]: row.id }, `${path}.id`),
    axis: choice({ [`${path}.axis`]: row.axis }, `${path}.axis`, ['x', 'y']),
    position: number({ [position]: row.position }, position, { min: -100000, max: 100000 }),
    ...colorField(row.color, `${path}.color`),
  };
}

function trackFit(screen: CanvasScreen, grid: Extract<CanvasGrid, { count: number }>): void {
  const columns = grid.kind === 'columns';
  // Match the iframe's document-space aspect ratio before board scaling.
  const span = columns ? screen.viewportWidth : screen.height * screen.viewportWidth / screen.width;
  if (span - 2 * grid.margin - (grid.count - 1) * grid.gutter > 0) return;
  rejectInput('canvas.guides.fit', `Grid ${diagnosticLabel(grid.id)} leaves no positive track on ${columns ? 'x' : 'y'}.`);
}

function grid(screen: CanvasScreen, row: Input, path: string): CanvasGrid {
  const kind = choice({ [`${path}.kind`]: row.kind }, `${path}.kind`, ['columns', 'rows', 'square']);
  const common = ['id', 'kind', 'color', 'visible'];
  const appearance = {
    id: id({ [`${path}.id`]: row.id }, `${path}.id`),
    ...visibility(row.visible, `${path}.visible`),
    ...colorField(row.color, `${path}.color`),
  };
  // Square grids have a fixed step and no track count or inset fields.
  if (kind === 'square') {
    keys(row, path, [...common, 'step']);
    return { ...appearance, kind, step: integer(row, path, 'step', 1, 9999) };
  }
  keys(row, path, [...common, 'count', 'margin', 'gutter']);
  const tracks = {
    ...appearance, kind, count: integer(row, path, 'count', 1, 64),
    margin: integer(row, path, 'margin', 0, 9999), gutter: integer(row, path, 'gutter', 0, 9999),
  };
  trackFit(screen, tracks);
  return tracks;
}

function list<T extends { id: string }>(
  value: unknown, key: string, max: number, parse: (row: Input, path: string) => T,
): T[] {
  if (!Array.isArray(value) || value.length > max) fieldError(key, `an array of up to ${max} entries`, prefix);
  const seen = new Set<string>();
  return Array.from(value, (entry: unknown, index) => {
    const path = `${key}[${index}]`;
    const row = parse(record(entry, path), path);
    // IDs identify individual overlay entries across replacements.
    if (seen.has(row.id)) rejectInput('canvas.guides.duplicate', `Guide or grid ${diagnosticLabel(row.id)} occurs twice.`);
    seen.add(row.id);
    return row;
  });
}

function sameList(previous: readonly (CanvasGuide | CanvasGrid)[] | undefined, next: readonly (CanvasGuide | CanvasGrid)[]): boolean {
  // SQL JSON storage can reorder object keys. Compare fields to avoid history for an identical replacement.
  return (previous?.length ?? 0) === next.length && next.every((entry, index) => {
    const prior = previous?.[index];
    return prior !== undefined && Object.keys(prior).length === Object.keys(entry).length
      && Object.entries(entry).every(([key, value]) => Reflect.get(prior, key) === value);
  });
}

// TODO(job 30): Clip off-frame guides and suppress grids that no longer fit at overlay render time.
export function setGrid({ board, input }: Mutation): CanvasSnapshot {
  const screen = screenById({ board, screenId: id(input, 'screenId') });
  const grids = list(input.grids, 'grids', 8, (row, path) => grid(screen, row, path));
  return sameList(screen.grids, grids) ? board : replaceScreen({ board, replacement: { ...screen, grids } });
}

export function setGuides({ board, input }: Mutation): CanvasSnapshot {
  const screen = screenById({ board, screenId: id(input, 'screenId') });
  const guides = list(input.guides, 'guides', 200, guide);
  return sameList(screen.guides, guides) ? board : replaceScreen({ board, replacement: { ...screen, guides } });
}
