import type { ICellData, IWorkbookData, IWorksheetData } from '@univerjs/core';
import { OfficeError } from '../core/errors.js';
import {
  cellRange, commentPoint, intersects, newId, notesByCell, rangeAddress, readResource, sheetFeatures, shiftFeatures, updateSheetResource,
  type CommentData, type ConditionalRule, type DrawingSheet, type FeatureRange, type FilterData, type NoteData, type SheetFeatures,
  type TableSheet, type ValidationRule,
} from './features.js';
import { applyGridSpans, moveCharts } from './grid-changes.js';
import { gridTab } from './layout.js';
import { checkSheetSize } from './limits.js';
import { columnName } from './merges.js';
import type { SheetPatch, SheetRule, WorkbookContent } from './model.js';
import { mapCellReferences, parsePoint } from './references.js';
import { captureWorkbook, readGridCell, restoreWorkbook, toGridCell, workbookGrid } from './workbook.js';

type Grid = Partial<IWorkbookData>;
type Tab = Partial<IWorksheetData>;
type Patch<Op extends SheetPatch['op']> = Extract<SheetPatch, { op: Op }>;
export type FeaturePatch = Patch<'sheet.insert_rows' | 'sheet.insert_columns' | 'sheet.sort_range' | 'sheet.replace' | 'sheet.add_rule'
  | 'sheet.annotate' | 'sheet.add_image' | 'sheet.remove_feature'>;

export const pictureLimits = { bytes: 2_000_000, pixels: 4_000 } as const;
const insertLimit = 1_000;

function invalid(message: string): never {
  throw new OfficeError('invalid-range', message);
}

function parseArea(range: string): FeatureRange {
  const [first = '', last = first, extra] = range.split(':');
  const start = parsePoint(first);
  const end = parsePoint(last);
  if (extra !== undefined || start.row === undefined || start.column === undefined || end.row === undefined || end.column === undefined
    || end.row < start.row || end.column < start.column) invalid('Enter a cell range such as A1:C10.');
  checkSheetSize({ rows: end.row + 1, columns: end.column + 1 });
  return { startRow: start.row, startColumn: start.column, endRow: end.row, endColumn: end.column };
}

function parseCell(cell: string) {
  const area = parseArea(cell);
  if (area.startRow !== area.endRow || area.startColumn !== area.endColumn) invalid('Enter a single cell, such as B2.');
  return { row: area.startRow, column: area.startColumn };
}

function grow(tab: Tab, { endRow, endColumn }: FeatureRange) {
  tab.rowCount = Math.max(tab.rowCount ?? 0, endRow + 1);
  tab.columnCount = Math.max(tab.columnCount ?? 0, endColumn + 1);
}

const absoluteRange = (range: FeatureRange, unitId: string, sheetId: string) => ({ ...range, unitId, sheetId, rangeType: 0 });

type InsertPatch = Patch<'sheet.insert_rows' | 'sheet.insert_columns'>;

export function insertSpan(patch: InsertPatch, sheet: string) {
  const count = patch.count ?? 1;
  if (count < 1 || count > insertLimit) invalid(`Insert between 1 and ${insertLimit} rows or columns at a time.`);
  const axis = patch.op === 'sheet.insert_rows' ? 'row' as const : 'column' as const;
  const anchor = patch.op === 'sheet.insert_rows' ? patch.row - 1 : parsePoint(patch.column).column!;
  const from = anchor + (patch.position === 'below' || patch.position === 'right' ? 1 : 0);
  return { sheet, axis, action: 'insert' as const, from, to: from + count - 1 };
}

function insertLines(grid: Grid, content: WorkbookContent, patch: InsertPatch, sheet: string) {
  const span = insertSpan(patch, sheet);
  const count = span.to - span.from + 1;
  const { id, tab } = gridTab(grid, sheet);
  applyGridSpans(grid, [span], workbookGrid(content.workbook.grid));
  shiftFeatures(grid, id, span);
  if (span.axis === 'row') tab.rowCount = (tab.rowCount ?? 0) + count;
  else tab.columnCount = (tab.columnCount ?? 0) + count;
  content.charts = moveCharts(content.charts, [span], content.workbook.worksheets[0]!.name);
}

function sortKey(cell: ICellData | undefined) {
  if (!cell) return null;
  const { value } = readGridCell({ row: 0, column: 0, cell });
  return value === '' ? null : value;
}

/** Numbers first, then text, then true/false; blanks always last, as spreadsheet programs order them. */
function compareKeys(a: unknown, b: unknown, direction: number) {
  if (a === null || b === null) return a === b ? 0 : a === null ? 1 : -1;
  const rank = (value: unknown) => typeof value === 'number' ? 0 : typeof value === 'string' ? 1 : 2;
  if (rank(a) !== rank(b)) return (rank(a) - rank(b)) * direction;
  return (typeof a === 'string' ? a.localeCompare(b as string, undefined, { numeric: true }) : Number(a) - Number(b)) * direction;
}

function movedFormula(formula: string, delta: number) {
  return mapCellReferences(formula, (_sheet, points) => points.map(point =>
    point.row === undefined || point.rowMark ? point : { ...point, row: Math.max(0, point.row + delta) }));
}

type CellData = NonNullable<Tab['cellData']>;

function sortColumn(tab: Tab, area: FeatureRange, name: string) {
  const column = parsePoint(name).column;
  if (column === undefined || column < area.startColumn || column > area.endColumn) invalid('Sort by a column inside the range.');
  if ((tab.mergeData ?? []).some(merge => intersects(merge, area))) invalid('Unmerge the cells in the range before sorting.');
  return column;
}

type SortColumn = { column: number; direction: number };

/** Ties on the first column go to the next, then keep their order. */
function sortedRows(data: CellData, rows: number[], columns: SortColumn[]) {
  const compare = (a: number, b: number) => {
    for (const { column, direction } of columns) {
      const order = compareKeys(sortKey(data[a]?.[column]), sortKey(data[b]?.[column]), direction);
      if (order) return order;
    }
    return a - b;
  };
  return [...rows].sort(compare);
}

function placeCell(line: Record<number, ICellData>, column: number, cell: ICellData | undefined, delta: number) {
  if (!cell) delete line[column];
  // Relative references keep pointing at their own row's neighbours, as when the grid sorts.
  else line[column] = cell.f ? { ...cell, f: movedFormula(cell.f, delta), si: undefined } : cell;
}

/** Rewrites the block in its sorted order; `order[i]` is the row whose cells move to `rows[i]`. */
function writeRows(data: CellData, area: FeatureRange, rows: number[], order: number[]) {
  const cells = new Map(rows.map(row => [row, Array.from({ length: area.endColumn - area.startColumn + 1 },
    (_, index) => data[row]?.[area.startColumn + index])]));
  for (const [index, source] of order.entries()) {
    const target = rows[index]!;
    const line = (data[target] ??= {});
    for (const [offset, cell] of cells.get(source)!.entries()) placeCell(line, area.startColumn + offset, cell, target - source);
  }
}

/** Notes and comments travel with the row of the cell they are on. */
function moveAnnotations(grid: Grid, id: string, moved: (row: number, column: number) => number) {
  const features = sheetFeatures(grid, id);
  if (features.notes.length) updateSheetResource(grid, 'note', id, () => notesByCell(features.notes.map(note => ({ ...note, row: moved(note.row, note.col) }))));
  if (features.comments.length) updateSheetResource<CommentData[]>(grid, 'comment', id, comments => (comments ?? []).map(comment => {
    const at = commentPoint(comment);
    return { ...comment, ref: `${columnName(at.column)}${moved(at.row, at.column) + 1}` };
  }));
}

function sortRange(grid: Grid, patch: Patch<'sheet.sort_range'>, sheet: string) {
  const area = parseArea(patch.range);
  const { id, tab } = gridTab(grid, sheet);
  const columns = [{ column: patch.column, descending: patch.descending }, ...patch.thenBy ?? []]
    .map(key => ({ column: sortColumn(tab, area, key.column), direction: key.descending ? -1 : 1 }));
  const data = (tab.cellData ??= {});
  const first = area.startRow + (patch.header ? 1 : 0);
  const rows = Array.from({ length: area.endRow - first + 1 }, (_, index) => first + index);
  if (rows.length < 2) invalid('Choose at least two rows to sort.');
  const order = sortedRows(data, rows, columns);
  writeRows(data, area, rows, order);
  const sources = new Map(order.map((source, index) => [source, rows[index]!]));
  moveAnnotations(grid, id, (row, at) => at >= area.startColumn && at <= area.endColumn ? sources.get(row) ?? row : row);
}

function replacedText(text: string, patch: Patch<'sheet.replace'>) {
  const fold = (value: string) => patch.matchCase ? value : value.toLowerCase();
  if (patch.wholeCell) return fold(text) === fold(patch.find) ? patch.replace : text;
  const escaped = patch.find.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  return text.replace(new RegExp(escaped, patch.matchCase ? 'gu' : 'giu'), () => patch.replace);
}

/** The cell with the text replaced, or undefined when this typed value does not change. */
function replacedCell(cell: ICellData, patch: Patch<'sheet.replace'>): ICellData | undefined {
  const { value } = readGridCell({ row: 0, column: 0, cell });
  if (value === null || typeof value === 'boolean') return undefined;
  const next = replacedText(String(value), patch);
  if (next === String(value)) return undefined;
  const { p: _rich, v: _value, t: _type, ...style } = cell;
  const number = typeof value === 'number' && next.trim() !== '' && Number.isFinite(Number(next));
  return { ...style, ...toGridCell({ row: 0, column: 0, value: number ? Number(next) : next }) };
}

function replaceInLine(line: Record<string, ICellData | undefined>, patch: Patch<'sheet.replace'>) {
  let changed = 0;
  for (const [column, cell] of Object.entries(line)) {
    if (!cell || cell.f) continue;
    const next = replacedCell(cell, patch);
    if (!next) continue;
    line[column] = next;
    changed++;
  }
  return changed;
}

/** Replaces in typed values only. Formulas are left alone so a replacement cannot break them. */
function replaceValues(grid: Grid, patch: Patch<'sheet.replace'>) {
  let changed = 0;
  for (const id of grid.sheetOrder ?? []) {
    const tab = grid.sheets![id]!;
    if (patch.sheet !== undefined && tab.name !== patch.sheet) continue;
    for (const line of Object.values(tab.cellData ?? {})) changed += replaceInLine(line as Record<string, ICellData | undefined>, patch);
  }
  if (!changed) invalid(`No typed values match "${patch.find}".`);
}

type ConditionalPatchRule = Extract<SheetRule, { type: 'conditional' }>;

const textOperators: readonly string[] = ['containsText', 'notContainsText', 'beginsWith', 'endsWith'];

/** True when the condition compares numbers rather than text. */
function numericCondition(rule: ConditionalPatchRule) {
  if (textOperators.includes(rule.operator)) return false;
  if (typeof rule.value === 'number') return true;
  if (rule.operator !== 'equal' && rule.operator !== 'notEqual') invalid('Comparisons such as greater than need a number.');
  return false;
}

function conditionStyle(rule: ConditionalPatchRule) {
  const style = {
    ...(rule.background && { bg: { rgb: rule.background } }), ...(rule.color && { cl: { rgb: rule.color } }),
    ...(rule.bold !== undefined && { bl: Number(rule.bold) }),
  };
  if (!Object.keys(style).length) invalid('Choose a background, a text color or bold for the matching cells.');
  return style;
}

function conditionalRule(rule: ConditionalPatchRule): ConditionalRule['rule'] {
  const numeric = numericCondition(rule);
  if (rule.operator === 'between' && rule.maximum === undefined) invalid('A between condition needs a maximum.');
  const style = conditionStyle(rule);
  const single = numeric ? rule.value : String(rule.value);
  return {
    type: 'highlightCell', subType: numeric ? 'number' : 'text', operator: rule.operator, style,
    value: rule.operator === 'between' ? [rule.value, rule.maximum] : single,
  };
}

function tableColumns(tab: Tab, area: FeatureRange) {
  const used = new Set<string>();
  return Array.from({ length: area.endColumn - area.startColumn + 1 }, (_, index) => {
    const cell = tab.cellData?.[area.startRow]?.[area.startColumn + index];
    const text = cell ? String(readGridCell({ row: 0, column: 0, cell }).value ?? '').trim() : '';
    let name = text || `Column ${index + 1}`;
    for (let number = 2; used.has(name.toLowerCase()); number++) name = `${text || 'Column'} ${number}`;
    used.add(name.toLowerCase());
    return { id: newId(), displayName: name, dataType: 'string', formula: '', showFilterButton: true, meta: {}, style: {} };
  });
}

type RuleTarget<Type extends SheetRule['type']> = {
  grid: Grid; tab: Tab; id: string; area: FeatureRange; range: ReturnType<typeof absoluteRange>; rule: Extract<SheetRule, { type: Type }>;
};

type FilterColumn = { colId: number; filters?: { filters?: string[] } };

const shownText = (tab: Tab, row: number, column: number) => {
  const cell = tab.cellData?.[row]?.[column];
  return cell ? String(readGridCell({ row, column, cell }).value ?? '') : '';
};

/** The rows below the header that some column's chosen values leave out. */
function filteredRows(tab: Tab, ref: FeatureRange, columns: FilterColumn[]) {
  const hidden: number[] = [];
  for (let row = ref.startRow + 1; row <= ref.endRow; row++) {
    const shown = columns.every(column => !column.filters?.filters || column.filters.filters.includes(shownText(tab, row, column.colId)));
    if (!shown) hidden.push(row);
  }
  return hidden;
}

function chosenColumn(ref: FeatureRange, name: string) {
  const column = parsePoint(name).column;
  if (column === undefined || column < ref.startColumn || column > ref.endColumn) {
    invalid(`Choose a column inside the filter, ${rangeAddress(ref)}.`);
  }
  return column;
}

/** Adds a filter, or chooses the values one of its columns shows. */
function addFilter({ grid, tab, id, range, rule }: RuleTarget<'filter'>) {
  const existing = sheetFeatures(grid, id).filter;
  if (rule.column === undefined) {
    if (rule.values) invalid('Supply the column whose values to show.');
    if (existing) invalid('The sheet already has a filter. Remove it, or supply a column and values to choose what it shows.');
  }
  const ref = existing?.ref ?? range;
  const columns = (existing?.filterColumns ?? []) as FilterColumn[];
  let next = columns;
  if (rule.column !== undefined) {
    const colId = chosenColumn(ref, rule.column);
    next = [...columns.filter(column => column.colId !== colId), ...(rule.values ? [{ colId, filters: { filters: rule.values } }] : [])];
  }
  updateSheetResource<FilterData>(grid, 'filter', id, () => ({ ref, filterColumns: next, cachedFilteredOut: filteredRows(tab, ref, next) }));
}

function addConditional({ grid, id, range, rule }: RuleTarget<'conditional'>) {
  updateSheetResource<ConditionalRule[]>(grid, 'conditional', id, rules => [
    { cfId: newId(), ranges: [range], stopIfTrue: false, rule: conditionalRule(rule) }, ...rules ?? [],
  ]);
}

function tableName(grid: Grid, requested: string | undefined) {
  const names = new Set(Object.values(readResource(grid, 'table') as Record<string, TableSheet>)
    .flatMap(entry => entry.tables.map(table => table.name.toLowerCase())));
  let name = requested?.trim();
  if (name && names.has(name.toLowerCase())) invalid('Choose a unique table name.');
  for (let number = 1; !name; number++) if (!names.has(`table${number}`)) name = `Table${number}`;
  return name;
}

function addTable({ grid, tab, id, area, range, rule }: RuleTarget<'table'>) {
  if (area.endRow === area.startRow) invalid('A table needs a header row and at least one data row.');
  if (sheetFeatures(grid, id).tables.some(table => intersects(table.range, area))) invalid('The range overlaps a table.');
  const name = tableName(grid, rule.name);
  updateSheetResource<TableSheet>(grid, 'table', id, entry => ({ tableFilteredOutRows: [], ...entry, tables: [...entry?.tables ?? [], {
    id: newId(), name, range, columns: tableColumns(tab, area), filters: { tableColumnFilterList: [] },
    options: { showHeader: true, showFooter: false, showAutoFilter: true, tableStyleId: 'table-default-0' },
  }] }));
}

function addNumberRule({ grid, id, range, rule }: RuleTarget<'number'>) {
  if (rule.operator === 'between' && rule.maximum === undefined) invalid('A between rule needs a maximum.');
  updateSheetResource<ValidationRule[]>(grid, 'validation', id, rules => [...rules ?? [], { uid: newId(), ranges: [range], type: 'decimal',
    operator: rule.operator, formula1: String(rule.value), ...(rule.operator === 'between' && { formula2: String(rule.maximum) }) }]);
}

/** Drop-down lists and checkboxes. */
function addChoiceRule({ grid, id, range, rule }: RuleTarget<'dropdown'> | RuleTarget<'checkbox'>) {
  const list = rule.type === 'dropdown';
  if (list && !rule.values.length) invalid('A drop-down needs at least one choice.');
  updateSheetResource<ValidationRule[]>(grid, 'validation', id, rules => [...rules ?? [], {
    uid: newId(), ranges: [range], type: list ? 'list' : 'checkbox',
    ...(list && { formula1: JSON.stringify(rule.values), showDropDown: true }),
  }]);
}

const ruleAdders: { [Type in SheetRule['type']]: (target: RuleTarget<Type>) => void } = {
  filter: addFilter, conditional: addConditional, table: addTable, number: addNumberRule, dropdown: addChoiceRule, checkbox: addChoiceRule,
};

function addRule(grid: Grid, patch: Patch<'sheet.add_rule'>, sheet: string, unitId: string) {
  const area = parseArea(patch.range);
  const { id, tab } = gridTab(grid, sheet);
  grow(tab, area);
  const range = absoluteRange(area, unitId, id);
  const add = ruleAdders[patch.rule.type] as (target: RuleTarget<SheetRule['type']>) => void;
  add({ grid, tab, id, area, range, rule: patch.rule });
}

export function checkUrl(url: string) {
  if (url.startsWith('#') || /^(?:https?:\/\/|mailto:)\S+$/iu.test(url)) return url;
  invalid('Links must start with http://, https://, mailto: or #.');
}

type Note = { grid: Grid; tab: Tab; id: string; unitId: string; at: { row: number; column: number }; patch: Patch<'sheet.annotate'> };

function annotateLink({ tab, at, patch }: Note) {
  if (!patch.url) invalid('Supply the link address.');
  const url = checkUrl(patch.url);
  const row = ((tab.cellData ??= {})[at.row] ??= {});
  const cell = row[at.column] ?? {};
  if (cell.f) invalid('Links go in cells without a formula.');
  const label = patch.text || currentLabel(at, cell) || url;
  const { v: _value, t: _type, p: _rich, ...style } = cell;
  row[at.column] = { ...style, p: { id: 'd', documentStyle: {}, body: { dataStream: `${label}\r\n`, paragraphs: [{ startIndex: label.length }],
    customRanges: [{ rangeType: 0, rangeId: newId(), properties: { url }, startIndex: 0, endIndex: label.length - 1 }] } } as never };
}

/** The cell's shown value as text, empty when it has none. */
function currentLabel(at: { row: number; column: number }, cell: ICellData) {
  const current = cell.p || cell.v !== undefined ? readGridCell({ ...at, cell }).value : null;
  return current === null ? '' : String(current);
}

function annotateNote({ grid, id, at, patch }: Note) {
  const notes = sheetFeatures(grid, id).notes.filter(note => note.row !== at.row || note.col !== at.column);
  updateSheetResource(grid, 'note', id, () => notesByCell([...notes,
    { id: newId(), row: at.row, col: at.column, width: 160, height: 80, note: patch.text! } satisfies NoteData]));
}

function annotateComment({ grid, id, unitId, at, patch }: Note) {
  const ref = rangeAddress(cellRange(at.row, at.column));
  updateSheetResource<CommentData[]>(grid, 'comment', id, comments => {
    const thread = comments?.find(comment => comment.ref === ref);
    const comment: CommentData = {
      id: newId(), threadId: thread?.threadId ?? newId(), ref, unitId, subUnitId: id, personId: 'assistant',
      dT: new Date().toISOString().slice(0, 16).replace('T', ' ').replaceAll('-', '/'), attachments: [],
      text: { dataStream: `${patch.text!}\r\n` },
    };
    if (!thread) return [...comments ?? [], { ...comment, children: [] }];
    return comments!.map(other => other === thread ? { ...thread, children: [...thread.children ?? [], { ...comment, parentId: thread.id }] } : other);
  });
}

function annotate(grid: Grid, patch: Patch<'sheet.annotate'>, sheet: string, unitId: string) {
  const at = parseCell(patch.cell);
  const { id, tab } = gridTab(grid, sheet);
  grow(tab, cellRange(at.row, at.column));
  const target = { grid, tab, id, unitId, at, patch };
  if (patch.kind === 'link') return annotateLink(target);
  if (!patch.text?.trim()) invalid(`Supply the ${patch.kind} text.`);
  if (patch.kind === 'note') return annotateNote(target);
  annotateComment(target);
}

function addImage(grid: Grid, patch: Patch<'sheet.add_image'>, sheet: string, unitId: string) {
  if (!/^data:image\/(?:png|jpeg|gif);base64,[A-Za-z0-9+/]+=*$/u.test(patch.data)) {
    throw new OfficeError('bad-format', 'Supply the picture as a base64 data URL of a PNG, JPEG or GIF file.');
  }
  if (patch.data.length > pictureLimits.bytes * 4 / 3 + 64) invalid(`Pictures must be ${pictureLimits.bytes / 1_000_000} MB or smaller.`);
  const at = parseCell(patch.cell);
  const { id, tab } = gridTab(grid, sheet);
  const width = patch.width ?? 240;
  const height = patch.height ?? 160;
  const from = { row: at.row, column: at.column, rowOffset: 0, columnOffset: 0 };
  // Cells default to 88 by 24 pixels; the grid corrects the anchor from the real sizes when it opens.
  const to = { row: at.row + Math.floor(height / 24), column: at.column + Math.floor(width / 88), rowOffset: height % 24, columnOffset: width % 88 };
  grow(tab, cellRange(to.row, to.column));
  const drawingId = newId();
  updateSheetResource<DrawingSheet>(grid, 'image', id, current => ({
    data: { ...current?.data, [drawingId]: {
      unitId, subUnitId: id, drawingId, drawingType: 0, imageSourceType: 'BASE64', source: patch.data,
      transform: { left: 46 + at.column * 88, top: 20 + at.row * 24, width, height, angle: 0 },
      sheetTransform: { from, to }, axisAlignSheetTransform: { from, to },
    } },
    order: [...current?.order ?? [], drawingId],
  }));
}

type Removal = { grid: Grid; tab: Tab; id: string; current: SheetFeatures; hit: (range: FeatureRange) => boolean };

const without = <T>(items: T[], matches: (item: T) => boolean) => items.filter(item => !matches(item));

const hitCell = ({ hit }: Removal, row: number, column: number) => hit(cellRange(row, column));

function removeFilter({ grid, id, current, hit }: Removal) {
  if (!current.filter || !hit(current.filter.ref)) return 0;
  updateSheetResource(grid, 'filter', id, () => undefined);
  return 1;
}

const removeRules = (kind: 'conditional' | 'validation') => ({ grid, id, current, hit }: Removal) => {
  const before: (ConditionalRule | ValidationRule)[] = current[kind];
  const rules = without(before, rule => rule.ranges.some(hit));
  updateSheetResource(grid, kind, id, () => rules.length ? rules : undefined);
  return before.length - rules.length;
};

function removeNotes(removal: Removal) {
  const { grid, id, current } = removal;
  const notes = without(current.notes, note => hitCell(removal, note.row, note.col));
  updateSheetResource(grid, 'note', id, () => notesByCell(notes));
  return current.notes.length - notes.length;
}

function removeComments(removal: Removal) {
  const { grid, id, current } = removal;
  const comments = without(current.comments, comment => { const point = commentPoint(comment); return hitCell(removal, point.row, point.column); });
  updateSheetResource(grid, 'comment', id, () => comments.length ? comments : undefined);
  return current.comments.length - comments.length;
}

function removeTables({ grid, id, current, hit }: Removal) {
  const tables = without(current.tables, table => hit(table.range));
  updateSheetResource<TableSheet>(grid, 'table', id, entry => tables.length ? { ...entry, tables } : undefined);
  return current.tables.length - tables.length;
}

function removeImages(removal: Removal) {
  const { grid, id, current } = removal;
  let removed = 0;
  updateSheetResource<DrawingSheet>(grid, 'image', id, entry => {
    if (!entry) return undefined;
    const images = without(current.images, image => Boolean(image.sheetTransform)
      && hitCell(removal, image.sheetTransform!.from.row, image.sheetTransform!.from.column));
    removed = current.images.length - images.length;
    const order = images.map(image => image.drawingId);
    return order.length ? { data: Object.fromEntries(images.map(image => [image.drawingId, image])), order } : undefined;
  });
  return removed;
}

function removeLinks(removal: Removal) {
  const { tab, current } = removal;
  const links = current.links.filter(link => hitCell(removal, link.row, link.column));
  for (const link of links) {
    const cell = tab.cellData![link.row]![link.column]!;
    const { p: rich, v: _value, t: _type, ...style } = cell;
    tab.cellData![link.row]![link.column] = { ...style, ...toGridCell({ ...link, value: rich!.body!.dataStream.replace(/\r\n$/u, '') }) };
  }
  return links.length;
}

type RemovableFeature = Patch<'sheet.remove_feature'>['feature'];

const removers: Record<GridFeature, (removal: Removal) => number> = {
  filter: removeFilter, conditional: removeRules('conditional'), validation: removeRules('validation'), note: removeNotes,
  comment: removeComments, table: removeTables, image: removeImages, link: removeLinks,
};

const featureNames: Partial<Record<RemovableFeature, string>> = { validation: 'validation rule', conditional: 'conditional format' };

/** Charts are numbered from 1, in the order a read lists them. */
export function chartAt(content: WorkbookContent, chart: number) {
  const found = content.charts[chart - 1];
  if (!found) invalid(`There is no chart ${chart}. Read the spreadsheet to list its charts by number.`);
  return found;
}

function removeChart(content: WorkbookContent, chart: number | undefined) {
  if (chart === undefined) invalid('Supply the chart number. Read the spreadsheet to list its charts.');
  chartAt(content, chart);
  content.charts.splice(chart - 1, 1);
}

type GridFeature = Exclude<RemovableFeature, 'chart'>;

function removeFeature(grid: Grid, patch: Patch<'sheet.remove_feature'> & { feature: GridFeature }, sheet: string) {
  const { id, tab } = gridTab(grid, sheet);
  const area = patch.range === undefined ? undefined : parseArea(patch.range);
  const { feature } = patch;
  if (!area && feature !== 'filter') invalid('Supply the cell or range to remove it from.');
  const hit = (range: FeatureRange) => !area || intersects(range, area);
  const removed = removers[feature]({ grid, tab, id, current: sheetFeatures(grid, id), hit });
  if (!removed) invalid(`There is no ${featureNames[feature] ?? feature} there to remove.`);
}

export function applyFeaturePatch(content: WorkbookContent, patch: FeaturePatch) {
  // A chart is not part of the grid, so removing one leaves the grid alone.
  if (patch.op === 'sheet.remove_feature' && patch.feature === 'chart') removeChart(content, patch.chart);
  else applyGridFeature(content, patch);
}

function applyGridFeature(content: WorkbookContent, patch: FeaturePatch) {
  const grid = restoreWorkbook(content.workbook, 'Workbook');
  const first = content.workbook.worksheets[0]!.name;
  const sheet = patch.sheet ?? first;
  // The unit id is replaced when the grid opens; rules only need a stable placeholder here.
  const unitId = 'workbook';
  switch (patch.op) {
    case 'sheet.insert_rows':
    case 'sheet.insert_columns': insertLines(grid, content, patch, sheet); break;
    case 'sheet.sort_range': sortRange(grid, patch, sheet); break;
    case 'sheet.replace': replaceValues(grid, patch); break;
    case 'sheet.add_rule': addRule(grid, patch, sheet, unitId); break;
    case 'sheet.annotate': annotate(grid, patch, sheet, unitId); break;
    case 'sheet.add_image': addImage(grid, patch, sheet, unitId); break;
    case 'sheet.remove_feature': removeFeature(grid, patch as Parameters<typeof removeFeature>[1], sheet); break;
  }
  content.workbook = captureWorkbook(JSON.stringify(grid), content.workbook.format);
}
