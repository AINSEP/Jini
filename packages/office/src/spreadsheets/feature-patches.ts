import type { ICellData, IWorkbookData, IWorksheetData } from '@univerjs/core';
import { OfficeError } from '../core/errors.js';
import {
  cellRange, commentPoint, intersects, newId, notesByCell, rangeAddress, readResource, sheetFeatures, shiftFeatures, updateSheetResource,
  type CommentData, type ConditionalRule, type DrawingSheet, type FeatureRange, type FilterData, type NoteData, type TableSheet,
  type ValidationRule,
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

function insertLines(grid: Grid, content: WorkbookContent, patch: Patch<'sheet.insert_rows' | 'sheet.insert_columns'>, sheet: string) {
  const count = patch.count ?? 1;
  if (count < 1 || count > insertLimit) invalid(`Insert between 1 and ${insertLimit} rows or columns at a time.`);
  const axis = patch.op === 'sheet.insert_rows' ? 'row' as const : 'column' as const;
  const anchor = patch.op === 'sheet.insert_rows' ? patch.row - 1 : parsePoint(patch.column).column!;
  const from = anchor + (patch.position === 'below' || patch.position === 'right' ? 1 : 0);
  const span = { sheet, axis, action: 'insert' as const, from, to: from + count - 1 };
  const { id, tab } = gridTab(grid, sheet);
  applyGridSpans(grid, [span], workbookGrid(content.workbook.grid));
  shiftFeatures(grid, id, span);
  if (axis === 'row') tab.rowCount = (tab.rowCount ?? 0) + count;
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

function sortRange(grid: Grid, patch: Patch<'sheet.sort_range'>, sheet: string) {
  const area = parseArea(patch.range);
  const { id, tab } = gridTab(grid, sheet);
  const column = parsePoint(patch.column).column;
  if (column === undefined || column < area.startColumn || column > area.endColumn) invalid('Sort by a column inside the range.');
  if ((tab.mergeData ?? []).some(merge => intersects(merge, area))) invalid('Unmerge the cells in the range before sorting.');
  const data = (tab.cellData ??= {});
  const first = area.startRow + (patch.header ? 1 : 0);
  const rows = Array.from({ length: area.endRow - first + 1 }, (_, index) => first + index);
  if (rows.length < 2) invalid('Choose at least two rows to sort.');
  const cells = new Map(rows.map(row => [row, Array.from({ length: area.endColumn - area.startColumn + 1 },
    (_, index) => data[row]?.[area.startColumn + index])]));
  const order = [...rows].sort((a, b) => compareKeys(sortKey(data[a]?.[column]), sortKey(data[b]?.[column]), patch.descending ? -1 : 1) || a - b);
  const sources = new Map(order.map((source, index) => [source, rows[index]!]));
  for (const [index, source] of order.entries()) {
    const target = rows[index]!;
    const line = (data[target] ??= {});
    for (const [offset, cell] of cells.get(source)!.entries()) {
      if (!cell) delete line[area.startColumn + offset];
      // Relative references keep pointing at their own row's neighbours, as when the grid sorts.
      else line[area.startColumn + offset] = cell.f ? { ...cell, f: movedFormula(cell.f, target - source), si: undefined } : cell;
    }
  }
  const moved = (row: number, at: number) => at >= area.startColumn && at <= area.endColumn ? sources.get(row) ?? row : row;
  const features = sheetFeatures(grid, id);
  if (features.notes.length) updateSheetResource(grid, 'note', id, () => notesByCell(features.notes.map(note => ({ ...note, row: moved(note.row, note.col) }))));
  if (features.comments.length) updateSheetResource<CommentData[]>(grid, 'comment', id, comments => (comments ?? []).map(comment => {
    const at = commentPoint(comment);
    return { ...comment, ref: `${columnName(at.column)}${moved(at.row, at.column) + 1}` };
  }));
}

function replacedText(text: string, patch: Patch<'sheet.replace'>) {
  const fold = (value: string) => patch.matchCase ? value : value.toLowerCase();
  if (patch.wholeCell) return fold(text) === fold(patch.find) ? patch.replace : text;
  const escaped = patch.find.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  return text.replace(new RegExp(escaped, patch.matchCase ? 'gu' : 'giu'), () => patch.replace);
}

/** Replaces in typed values only. Formulas are left alone so a replacement cannot break them. */
function replaceValues(grid: Grid, patch: Patch<'sheet.replace'>) {
  let changed = 0;
  for (const id of grid.sheetOrder ?? []) {
    const tab = grid.sheets![id]!;
    if (patch.sheet !== undefined && tab.name !== patch.sheet) continue;
    for (const line of Object.values(tab.cellData ?? {})) {
      for (const [column, cell] of Object.entries(line as Record<string, ICellData | undefined>)) {
        if (!cell || cell.f) continue;
        const { value } = readGridCell({ row: 0, column: 0, cell });
        if (value === null || typeof value === 'boolean') continue;
        const next = replacedText(String(value), patch);
        if (next === String(value)) continue;
        const { p: _rich, v: _value, t: _type, ...style } = cell;
        const number = typeof value === 'number' && next.trim() !== '' && Number.isFinite(Number(next));
        (line as Record<string, ICellData>)[column] = { ...style, ...toGridCell({ row: 0, column: 0, value: number ? Number(next) : next }) };
        changed++;
      }
    }
  }
  if (!changed) invalid(`No typed values match "${patch.find}".`);
}

function conditionalRule(rule: Extract<SheetRule, { type: 'conditional' }>): ConditionalRule['rule'] {
  const text = ['containsText', 'notContainsText', 'beginsWith', 'endsWith'].includes(rule.operator);
  const numeric = !text && typeof rule.value === 'number';
  if (!text && !numeric) {
    if (rule.operator !== 'equal' && rule.operator !== 'notEqual') invalid('Comparisons such as greater than need a number.');
  }
  if (rule.operator === 'between' && rule.maximum === undefined) invalid('A between condition needs a maximum.');
  const style = {
    ...(rule.background && { bg: { rgb: rule.background } }), ...(rule.color && { cl: { rgb: rule.color } }),
    ...(rule.bold !== undefined && { bl: Number(rule.bold) }),
  };
  if (!Object.keys(style).length) invalid('Choose a background, a text color or bold for the matching cells.');
  return {
    type: 'highlightCell', subType: numeric ? 'number' : 'text', operator: rule.operator, style,
    value: rule.operator === 'between' ? [rule.value, rule.maximum] : text || !numeric ? String(rule.value) : rule.value,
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

function addRule(grid: Grid, patch: Patch<'sheet.add_rule'>, sheet: string, unitId: string) {
  const area = parseArea(patch.range);
  const { id, tab } = gridTab(grid, sheet);
  grow(tab, area);
  const range = absoluteRange(area, unitId, id);
  const rule = patch.rule;
  const current = sheetFeatures(grid, id);
  if (rule.type === 'filter') {
    if (current.filter) invalid('The sheet already has a filter. Remove it before adding another.');
    updateSheetResource<FilterData>(grid, 'filter', id, () => ({ ref: range, filterColumns: [], cachedFilteredOut: [] }));
  } else if (rule.type === 'conditional') {
    updateSheetResource<ConditionalRule[]>(grid, 'conditional', id, rules => [
      { cfId: newId(), ranges: [range], stopIfTrue: false, rule: conditionalRule(rule) }, ...rules ?? [],
    ]);
  } else if (rule.type === 'table') {
    if (area.endRow === area.startRow) invalid('A table needs a header row and at least one data row.');
    if (current.tables.some(table => intersects(table.range, area))) invalid('The range overlaps a table.');
    const names = new Set(Object.values(readResource(grid, 'table') as Record<string, TableSheet>)
      .flatMap(entry => entry.tables.map(table => table.name.toLowerCase())));
    let name = rule.name?.trim();
    if (name && names.has(name.toLowerCase())) invalid('Choose a unique table name.');
    for (let number = 1; !name; number++) if (!names.has(`table${number}`)) name = `Table${number}`;
    updateSheetResource<TableSheet>(grid, 'table', id, entry => ({ tableFilteredOutRows: [], ...entry, tables: [...entry?.tables ?? [], {
      id: newId(), name: name!, range, columns: tableColumns(tab, area), filters: { tableColumnFilterList: [] },
      options: { showHeader: true, showFooter: false, showAutoFilter: true, tableStyleId: 'table-default-0' },
    }] }));
  } else if (rule.type === 'number') {
    if (rule.operator === 'between' && rule.maximum === undefined) invalid('A between rule needs a maximum.');
    updateSheetResource<ValidationRule[]>(grid, 'validation', id, rules => [...rules ?? [], { uid: newId(), ranges: [range], type: 'decimal',
      operator: rule.operator, formula1: String(rule.value), ...(rule.operator === 'between' && { formula2: String(rule.maximum) }) }]);
  } else {
    const list = rule.type === 'dropdown';
    if (list && !rule.values.length) invalid('A drop-down needs at least one choice.');
    updateSheetResource<ValidationRule[]>(grid, 'validation', id, rules => [...rules ?? [], {
      uid: newId(), ranges: [range], type: list ? 'list' : 'checkbox',
      ...(list && { formula1: JSON.stringify(rule.values), showDropDown: true }),
    }]);
  }
}

export function checkUrl(url: string) {
  if (url.startsWith('#') || /^(?:https?:\/\/|mailto:)\S+$/iu.test(url)) return url;
  invalid('Links must start with http://, https://, mailto: or #.');
}

function annotate(grid: Grid, patch: Patch<'sheet.annotate'>, sheet: string, unitId: string) {
  const at = parseCell(patch.cell);
  const { id, tab } = gridTab(grid, sheet);
  grow(tab, cellRange(at.row, at.column));
  if (patch.kind === 'link') {
    if (!patch.url) invalid('Supply the link address.');
    const url = checkUrl(patch.url);
    const row = ((tab.cellData ??= {})[at.row] ??= {});
    const cell = row[at.column] ?? {};
    if (cell.f) invalid('Links go in cells without a formula.');
    const current = cell.p || cell.v !== undefined ? readGridCell({ ...at, cell }).value : null;
    const label = patch.text || (current === null || current === '' ? url : String(current));
    const { v: _value, t: _type, p: _rich, ...style } = cell;
    row[at.column] = { ...style, p: { id: 'd', documentStyle: {}, body: { dataStream: `${label}\r\n`, paragraphs: [{ startIndex: label.length }],
      customRanges: [{ rangeType: 0, rangeId: newId(), properties: { url }, startIndex: 0, endIndex: label.length - 1 }] } } as never };
    return;
  }
  if (!patch.text?.trim()) invalid(`Supply the ${patch.kind} text.`);
  if (patch.kind === 'note') {
    const notes = sheetFeatures(grid, id).notes.filter(note => note.row !== at.row || note.col !== at.column);
    updateSheetResource(grid, 'note', id, () => notesByCell([...notes,
      { id: newId(), row: at.row, col: at.column, width: 160, height: 80, note: patch.text! } satisfies NoteData]));
    return;
  }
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

function removeFeature(grid: Grid, patch: Patch<'sheet.remove_feature'>, sheet: string) {
  const { id, tab } = gridTab(grid, sheet);
  const area = patch.range === undefined ? undefined : parseArea(patch.range);
  const { feature } = patch;
  if (!area && feature !== 'filter') invalid('Supply the cell or range to remove it from.');
  const hit = (range: FeatureRange) => !area || intersects(range, area);
  const at = (row: number, column: number) => hit(cellRange(row, column));
  const current = sheetFeatures(grid, id);
  let removed = 0;
  const keep = <T>(items: T[], matches: (item: T) => boolean) => items.filter(item => {
    const drop = matches(item);
    if (drop) removed++;
    return !drop;
  });
  if (feature === 'filter') {
    if (current.filter && hit(current.filter.ref)) { removed++; updateSheetResource(grid, 'filter', id, () => undefined); }
  } else if (feature === 'conditional' || feature === 'validation') {
    const rules = keep<ConditionalRule | ValidationRule>(current[feature], rule => rule.ranges.some(hit));
    updateSheetResource(grid, feature, id, () => rules.length ? rules : undefined);
  } else if (feature === 'note') {
    const notes = keep(current.notes, note => at(note.row, note.col));
    updateSheetResource(grid, 'note', id, () => notesByCell(notes));
  } else if (feature === 'comment') {
    const comments = keep(current.comments, comment => { const point = commentPoint(comment); return at(point.row, point.column); });
    updateSheetResource(grid, 'comment', id, () => comments.length ? comments : undefined);
  } else if (feature === 'table') {
    const tables = keep(current.tables, table => hit(table.range));
    updateSheetResource<TableSheet>(grid, 'table', id, entry => tables.length ? { ...entry, tables } : undefined);
  } else if (feature === 'image') {
    updateSheetResource<DrawingSheet>(grid, 'image', id, entry => {
      if (!entry) return undefined;
      const images = keep(current.images, image => Boolean(image.sheetTransform) && at(image.sheetTransform!.from.row, image.sheetTransform!.from.column));
      const order = images.map(image => image.drawingId);
      return order.length ? { data: Object.fromEntries(images.map(image => [image.drawingId, image])), order } : undefined;
    });
  } else {
    for (const link of current.links.filter(link => at(link.row, link.column))) {
      const cell = tab.cellData![link.row]![link.column]!;
      const { p: rich, v: _value, t: _type, ...style } = cell;
      tab.cellData![link.row]![link.column] = { ...style, ...toGridCell({ ...link, value: rich!.body!.dataStream.replace(/\r\n$/u, '') }) };
      removed++;
    }
  }
  if (!removed) invalid(`There is no ${feature === 'validation' ? 'validation rule' : feature === 'conditional' ? 'conditional format' : feature} there to remove.`);
}

export function applyFeaturePatch(content: WorkbookContent, patch: FeaturePatch) {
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
    case 'sheet.remove_feature': removeFeature(grid, patch, sheet); break;
  }
  content.workbook = captureWorkbook(JSON.stringify(grid), content.workbook.format);
}
