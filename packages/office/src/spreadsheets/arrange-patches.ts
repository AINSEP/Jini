import type { ICellData, IWorkbookData, IWorksheetData } from '@univerjs/core';
import { OfficeError } from '../core/errors.js';
import {
  cellRange, commentPoint, intersects, newId, notesByCell, rangeAddress, readResource, resourceNames, sheetFeatures, updateSheetResource,
  writeResource, type CommentData, type ConditionalRule, type DrawingSheet, type FeatureRange, type FilterData, type NoteData,
  type TableData, type TableSheet, type ValidationRule,
} from './features.js';
import { gridTab } from './grid-tab.js';
import { checkSheetSize } from './limits.js';
import type { SheetBorders, SheetPatch, WorkbookContent } from './model.js';
import { formatPoints, offsetFormula, parsePoint } from './references.js';
import { captureWorkbook, fitTabName, formulaReader, restoreWorkbook } from './workbook.js';

type Grid = Partial<IWorkbookData>;
type Tab = Partial<IWorksheetData>;
type Patch<Op extends SheetPatch['op']> = Extract<SheetPatch, { op: Op }>;

function invalid(message: string): never {
  throw new OfficeError('invalid-range', message);
}

export function parseArea(range: string): FeatureRange {
  const [first = '', last = first, extra] = range.split(':');
  const start = parsePoint(first);
  const end = parsePoint(last);
  if (extra !== undefined || start.row === undefined || start.column === undefined || end.row === undefined || end.column === undefined
    || end.row < start.row || end.column < start.column) invalid('Enter a cell range such as A1:C10.');
  checkSheetSize({ rows: end.row + 1, columns: end.column + 1 });
  return { startRow: start.row, startColumn: start.column, endRow: end.row, endColumn: end.column };
}

const contains = (outer: FeatureRange, inner: FeatureRange) => inner.startRow >= outer.startRow && inner.endRow <= outer.endRow
  && inner.startColumn >= outer.startColumn && inner.endColumn <= outer.endColumn;

const shifted = (range: FeatureRange, rows: number, columns: number): FeatureRange => ({ ...range, startRow: range.startRow + rows,
  endRow: range.endRow + rows, startColumn: range.startColumn + columns, endColumn: range.endColumn + columns });

const engine = () => import('./grid-engine.js').catch(cause => {
  throw new OfficeError('missing-capability',
    'This change needs the spreadsheet engine. Install @univerjs/core, @univerjs/sheets, @univerjs/sheets-formula and @univerjs/engine-formula in the host.',
    { cause });
});

const borderStyles = { none: 0, thin: 1, hair: 2, dotted: 3, dashed: 4, double: 7, medium: 8, thick: 13 } as const satisfies Record<SheetBorders['style'], number>;

export async function applyBorders(content: WorkbookContent, sheet: string, area: FeatureRange, borders: SheetBorders) {
  const grid = restoreWorkbook(content.workbook, 'Workbook');
  const { id, tab } = gridTab(grid, sheet);
  grow(tab, area);
  const { runGridCommand } = await engine();
  const next = await runGridCommand(grid, { kind: 'border', sheetId: id, area, sides: borders.sides,
    style: borderStyles[borders.style], color: borders.color ?? '#000000' });
  content.workbook = captureWorkbook(JSON.stringify(next), content.workbook.format);
  return content;
}

function grow(tab: Tab, { endRow, endColumn }: FeatureRange) {
  tab.rowCount = Math.max(tab.rowCount ?? 0, endRow + 1);
  tab.columnCount = Math.max(tab.columnCount ?? 0, endColumn + 1);
}

type Placement = { grid: Grid; fromId: string; toId: string; source: FeatureRange; rows: number; columns: number };

function copiedCell(cell: ICellData | undefined, formula: string | undefined, rows: number, columns: number): ICellData | undefined {
  if (!cell) return undefined;
  const copy = structuredClone(cell);
  if (!formula) return copy;
  const moved = offsetFormula(formula, rows, columns);
  if (moved === null) invalid('Copying there would point a formula off the sheet. Add $ to that reference or choose another destination.');
  delete copy.si;
  delete copy.v;
  return { ...copy, f: moved };
}

/** A paste of values keeps the destination's own formatting. */
function valueOnly(cell: ICellData | undefined, existing: ICellData | undefined): ICellData | undefined {
  const style = existing?.s ? { s: existing.s } : undefined;
  if (!cell) return style;
  const value = shownValue(cell);
  if (value === null) return style;
  return { v: value, ...(cell.t ? { t: cell.t } : {}), ...style };
}

const shownValue = (cell: ICellData) => cell.p?.body?.dataStream?.replace(/\r\n$/u, '') ?? cell.v ?? null;

/** What lands on each destination cell. Read in full first, so an overlapping destination copies what was there. */
function copiedCells(source: Tab, { source: area, rows, columns }: Placement, valuesOnly: boolean) {
  const cells: { row: number; column: number; cell: ICellData | undefined }[] = [];
  const formulaOf = formulaReader(source.cellData);
  for (let row = area.startRow; row <= area.endRow; row++) {
    for (let column = area.startColumn; column <= area.endColumn; column++) {
      const cell = source.cellData?.[row]?.[column];
      // A paste of values takes the cell as it stands, with its calculated value.
      cells.push({ row: row + rows, column: column + columns,
        cell: valuesOnly ? cell : copiedCell(cell, cell ? formulaOf(row, column, cell) : undefined, rows, columns) });
    }
  }
  return cells;
}

function writeCells(source: Tab, target: Tab, placement: Placement, valuesOnly: boolean) {
  const cells = copiedCells(source, placement, valuesOnly);
  const data = (target.cellData ??= {});
  for (const { row, column, cell } of cells) putCell(data, row, column, valuesOnly ? valueOnly(cell, data[row]?.[column]) : cell);
}

function putCell(data: NonNullable<Tab['cellData']>, row: number, column: number, cell: ICellData | undefined) {
  if (cell) (data[row] ??= {})[column] = cell;
  else if (data[row]) delete data[row]![column];
}

function copyMerges(source: Tab, target: Tab, { source: area, rows, columns }: Placement) {
  const destination = shifted(area, rows, columns);
  const existing = target.mergeData ?? [];
  if (existing.some(merge => intersects(merge, destination) && !contains(destination, merge))) {
    invalid(`${rangeAddress(destination)} cuts through merged cells. Unmerge them first.`);
  }
  const copied = (source.mergeData ?? []).filter(merge => contains(area, merge)).map(merge => ({ ...merge, ...shifted(merge, rows, columns) }));
  target.mergeData = [...existing.filter(merge => !contains(destination, merge)), ...copied];
}

export async function copyRange(content: WorkbookContent, patch: Patch<'sheet.copy_range'>) {
  const grid = restoreWorkbook(content.workbook, 'Workbook');
  const first = content.workbook.worksheets[0]!.name;
  const sheet = patch.sheet ?? first;
  const toSheet = patch.toSheet ?? sheet;
  const source = parseArea(patch.range);
  const corner = parseArea(patch.to);
  const rows = corner.startRow - source.startRow;
  const columns = corner.startColumn - source.startColumn;
  if (!rows && !columns && sheet === toSheet) invalid('Choose a destination that differs from the range itself.');
  const from = gridTab(grid, sheet);
  const to = gridTab(grid, toSheet);
  const destination = shifted(source, rows, columns);
  checkSheetSize({ rows: destination.endRow + 1, columns: destination.endColumn + 1 });
  grow(to.tab, destination);
  const placement = { grid, fromId: from.id, toId: to.id, source, rows, columns };
  if (patch.move && patch.valuesOnly) invalid('A move keeps formulas and formatting. Copy with valuesOnly, then clear the source.');
  if (patch.move) {
    const { runGridCommand } = await engine();
    const next = await runGridCommand(grid, { kind: 'move', sheetId: from.id, toSheetId: to.id, from: source, to: destination });
    moveFeatures({ ...placement, grid: next });
    moveChartRanges(content, placement, { sheet, toSheet, first });
    content.workbook = captureWorkbook(JSON.stringify(next), content.workbook.format);
    return content;
  }
  if (!patch.valuesOnly) copyMerges(from.tab, to.tab, placement);
  writeCells(from.tab, to.tab, placement, patch.valuesOnly === true);
  content.workbook = captureWorkbook(JSON.stringify(grid), content.workbook.format);
  return content;
}

function moveChartRanges(content: WorkbookContent, { source, rows, columns }: Placement, names: { sheet: string; toSheet: string; first: string }) {
  content.charts = content.charts.map(chart => {
    if ((chart.sheet ?? names.first) !== names.sheet || !contains(source, parseArea(chart.range))) return chart;
    const points = chart.range.split(':').map(parsePoint).map(point => ({ ...point, row: point.row! + rows, column: point.column! + columns }));
    return { ...chart, sheet: names.toSheet, range: formatPoints(points) };
  });
}

/** Where a cell's note, comment or picture anchor ends up, or undefined when it stays where it is. */
function movedCell({ source, rows, columns }: Placement, row: number, column: number) {
  return contains(source, cellRange(row, column)) ? { row: row + rows, column: column + columns } : undefined;
}

/** Splits add-on items between those that stay on the source tab and those that now sit on the destination. */
function relocate<T>(items: T[], move: (item: T) => T | undefined) {
  const stays: T[] = [];
  const goes: T[] = [];
  for (const item of items) {
    const moved = move(item);
    if (moved) goes.push(moved);
    else stays.push(item);
  }
  return { stays, goes };
}

/** Writes the two halves back, on one tab or two. `others` are the destination's items that the move did not replace. */
function store<T>(placement: Placement, kind: keyof typeof resourceNames, split: { stays: T[]; goes: T[] },
  existing: (sheetId: string) => T[], wrap: (items: T[]) => unknown) {
  const { grid, fromId, toId } = placement;
  if (!split.goes.length) return;
  const write = (sheetId: string, items: T[]) => updateSheetResource(grid, kind, sheetId, () => items.length ? wrap(items) : undefined);
  if (fromId === toId) return write(fromId, [...split.stays, ...split.goes]);
  write(toId, [...existing(toId), ...split.goes]);
  write(fromId, split.stays);
}

function moveNotes(placement: Placement) {
  const notes = (sheetId: string) => sheetFeatures(placement.grid, sheetId).notes;
  const split = relocate<NoteData>(notes(placement.fromId), note => {
    const at = movedCell(placement, note.row, note.col);
    return at && { ...note, row: at.row, col: at.column };
  });
  store(placement, 'note', split, notes, notesByCell);
}

function moveComments(placement: Placement) {
  const comments = (sheetId: string) => sheetFeatures(placement.grid, sheetId).comments;
  const split = relocate<CommentData>(comments(placement.fromId), comment => {
    const point = commentPoint(comment);
    const at = movedCell(placement, point.row, point.column);
    return at && { ...comment, ref: rangeAddress(cellRange(at.row, at.column)), subUnitId: placement.toId };
  });
  store(placement, 'comment', split, comments, items => items);
}

function movedArea({ source, rows, columns, toId }: Placement, range: FeatureRange) {
  return contains(source, range) ? { ...range, ...shifted(range, rows, columns), sheetId: toId } : undefined;
}

function moveRules(placement: Placement, kind: 'conditional' | 'validation') {
  type Rule = ConditionalRule | ValidationRule;
  const rules = (sheetId: string): Rule[] => sheetFeatures(placement.grid, sheetId)[kind];
  const split = relocate<Rule>(rules(placement.fromId), rule => {
    if (!rule.ranges.every(range => contains(placement.source, range))) return undefined;
    return { ...rule, ranges: rule.ranges.map(range => movedArea(placement, range)!) };
  });
  store(placement, kind, split, rules, items => items);
}

function moveTables(placement: Placement) {
  const tables = (sheetId: string) => sheetFeatures(placement.grid, sheetId).tables;
  const split = relocate<TableData>(tables(placement.fromId), table => {
    const range = movedArea(placement, table.range);
    return range && { ...table, range };
  });
  store(placement, 'table', split, tables, items => ({ tables: items, tableFilteredOutRows: [] }) satisfies TableSheet);
}

function moveFilter(placement: Placement) {
  const { grid, fromId, toId } = placement;
  const filter = sheetFeatures(grid, fromId).filter;
  const ref = filter && movedArea(placement, filter.ref);
  if (!ref) return;
  if (fromId !== toId && sheetFeatures(grid, toId).filter) invalid('The destination sheet already has a filter. Remove it first.');
  updateSheetResource(grid, 'filter', fromId, () => undefined);
  updateSheetResource<FilterData>(grid, 'filter', toId, () => ({ ...filter, ref, filterColumns: [], cachedFilteredOut: [] }));
}

function movePictures(placement: Placement) {
  const { grid, fromId, toId, rows, columns } = placement;
  const images = (sheetId: string) => sheetFeatures(grid, sheetId).images;
  const split = relocate(images(fromId), image => {
    const from = image.sheetTransform?.from;
    if (!from || !movedCell(placement, from.row, from.column)) return undefined;
    const shift = (anchor: typeof from) => ({ ...anchor, row: anchor.row + rows, column: anchor.column + columns });
    const sheetTransform = { from: shift(from), to: shift(image.sheetTransform!.to) };
    return { ...image, subUnitId: toId, sheetTransform, axisAlignSheetTransform: sheetTransform };
  });
  store(placement, 'image', split, images, items => ({ data: Object.fromEntries(items.map(item => [item.drawingId, item])),
    order: items.map(item => item.drawingId) }) satisfies DrawingSheet);
}

/** Add-on data travels with the cells it sits on, as it does when a range is dragged in the grid. */
function moveFeatures(placement: Placement) {
  if (!placement.grid.resources?.length) return;
  moveNotes(placement);
  moveComments(placement);
  moveRules(placement, 'conditional');
  moveRules(placement, 'validation');
  moveTables(placement);
  moveFilter(placement);
  movePictures(placement);
}

function checkFill(source: FeatureRange, target: FeatureRange) {
  const sameColumns = source.startColumn === target.startColumn && source.endColumn === target.endColumn;
  const sameRows = source.startRow === target.startRow && source.endRow === target.endRow;
  if (!contains(target, source) || (sameColumns === sameRows)) {
    invalid('The filled range must start from the source range and extend it in one direction, such as A1:A2 into A1:A10.');
  }
}

/** The drag handle: continues a series, or repeats the source with its formulas adjusted. */
export async function fillRange(content: WorkbookContent, patch: Patch<'sheet.fill'>) {
  const grid = restoreWorkbook(content.workbook, 'Workbook');
  const sheet = patch.sheet ?? content.workbook.worksheets[0]!.name;
  const source = parseArea(patch.range);
  const target = parseArea(patch.target);
  checkFill(source, target);
  const { id, tab } = gridTab(grid, sheet);
  grow(tab, target);
  const { runGridCommand } = await engine();
  const next = await runGridCommand(grid, { kind: 'fill', sheetId: id, source, target });
  content.workbook = captureWorkbook(JSON.stringify(next), content.workbook.format);
  return content;
}

/** Repoints the ids an add-on entry holds at its own tab. */
function retarget(value: unknown, from: string, to: string): unknown {
  if (Array.isArray(value)) return value.map(item => retarget(item, from, to));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) =>
    [key, (key === 'sheetId' || key === 'subUnitId') && item === from ? to : retarget(item, from, to)]));
}

/** Table names are unique across a workbook, so a copied table takes the next free one. */
function renameTables(grid: Grid, sheetId: string) {
  const taken = new Set(Object.values(readResource(grid, 'table') as Record<string, TableSheet>)
    .flatMap(entry => entry.tables.map(table => table.name.toLowerCase())));
  updateSheetResource<TableSheet>(grid, 'table', sheetId, entry => entry && { ...entry, tables: entry.tables.map(table => {
    let number = 2;
    while (taken.has(`${table.name}_${number}`.toLowerCase())) number++;
    taken.add(`${table.name}_${number}`.toLowerCase());
    return { ...table, id: newId(), name: `${table.name}_${number}` };
  }) });
}

function copyFeatures(grid: Grid, from: string, to: string) {
  if (!grid.resources?.length) return;
  for (const kind of Object.keys(resourceNames) as (keyof typeof resourceNames)[]) {
    const bySheet = readResource(grid, kind);
    if (bySheet[from] === undefined) continue;
    bySheet[to] = retarget(structuredClone(bySheet[from]), from, to);
    writeResource(grid, kind, bySheet);
  }
  renameTables(grid, to);
}

export function duplicateSheet(content: WorkbookContent, grid: Grid, sheet: string, name: string | undefined) {
  const { id, tab } = gridTab(grid, sheet);
  const taken = grid.sheetOrder!.map(other => grid.sheets![other]!.name!);
  if (name && taken.some(other => other.toLowerCase() === name.toLowerCase())) invalid('Choose a unique worksheet name.');
  const copyName = name ?? fitTabName(`${sheet} copy`, taken);
  const copyId = `sheet-${newId()}`;
  grid.sheets![copyId] = { ...structuredClone(tab), id: copyId, name: copyName };
  grid.sheetOrder!.splice(grid.sheetOrder!.indexOf(id) + 1, 0, copyId);
  copyFeatures(grid, id, copyId);
  content.charts.push(...content.charts.filter(chart => chart.sheet === sheet).map(chart => ({ ...chart, sheet: copyName })));
}

export function setSheetHidden(grid: Grid, sheet: string, hidden: boolean) {
  const { id, tab } = gridTab(grid, sheet);
  if (hidden && !grid.sheetOrder!.some(other => other !== id && !grid.sheets![other]!.hidden)) {
    invalid('A workbook needs at least one visible worksheet. Show another one before hiding this one.');
  }
  // Reapplying Hide preserves any stronger visibility state imported with the tab.
  tab.hidden = hidden ? tab.hidden || 1 : 0;
}

export function setTabColor(grid: Grid, sheet: string, color: string | undefined) {
  gridTab(grid, sheet).tab.tabColor = color ?? '';
}
