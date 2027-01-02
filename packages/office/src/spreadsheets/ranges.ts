import { enforceSheetProtection, savedSheetProtection } from './sheet-protection.js';
import { OfficeError } from '../core/errors.js';
import { checkCoordinates, checkLimit, checkSheetSize, checkWorksheets, gridSize, sheetLimits, type SheetLimits } from './limits.js';
import type { SheetCell, SheetDocument, SheetEdit, Worksheet } from './ports.js';
import { applyNumberFormat, captureWorkbook, workbookGrid } from './workbook.js';
import type { WorkbookContent, SheetPatch, Matrix } from './model.js';
import { assertGridVisibility, assertVisible, mergedRanges, rowPastMerges } from './merges.js';
import { applyLayout, layoutKeys, manageSheet, repaint, type FormatPatch } from './layout.js';
import { fitEditedGrid } from './grid-budget.js';
import { applyGridChanges, capturedCharts } from './grid-changes.js';
import { applyFeaturePatch } from './feature-patches.js';
import { captureNamedRangeDeletions, deleteSpan } from './delete-span.js';
import { applyBorders, copyRange, fillRange } from './arrange-patches.js';
import { chartAt } from './feature-patches.js';
import { recalculate } from './recalculate.js';

export function emptyWorksheet(name: string): Worksheet {
  return { name, rows: 0, columns: 0, cells: [] };
}

function coordinates(cell: string) {
  const coordinate = /^\$?([A-Z]+)\$?([1-9][0-9]*)$/iu.exec(cell);
  if (!coordinate) throw new OfficeError('invalid-range', 'Enter a valid A1 cell address.');
  const [, column, row] = coordinate;
  const index = [...column!.toUpperCase()].reduce((acc, letter) => acc * 26 + letter.charCodeAt(0) - 64, 0) - 1;
  const result = { column: index, row: Number(row) - 1 };
  checkCoordinates(result.row, result.column);
  return result;
}

export function bounds(range: string) {
  const [first, last, extra] = range.split(':');
  if (!first || extra !== undefined) throw new OfficeError('invalid-range', 'Enter one A1 cell or range.');
  const start = coordinates(first!);
  const end = coordinates(last ?? first!);
  if (end.row < start.row || end.column < start.column) throw new OfficeError('invalid-range', 'Enter the range from top left to bottom right.');
  return { start, end, size: (end.row - start.row + 1) * (end.column - start.column + 1) };
}

export function worksheet({ workbook }: WorkbookContent, name?: string) {
  const tab = name ? workbook.worksheets.find((sheet) => sheet.name === name) : workbook.worksheets[0];
  if (!tab) throw new OfficeError('invalid-range', 'Choose an existing worksheet.');
  return tab;
}

const cellKey = ({ row, column }: Pick<SheetCell, 'row' | 'column'>) => row * 16_384 + column;

export function readRange(content: WorkbookContent, name: string | undefined, range: string, limits: SheetLimits = {}) {
  const tab = worksheet(content, name);
  const { start, end, size } = bounds(range);
  checkLimit(limits, 'rows', end.row + 1);
  checkLimit(limits, 'columns', end.column + 1);
  checkLimit(limits, 'cells', size);
  checkLimit(limits, 'readCells', size);
  const cells = new Map(tab.cells.map((cell) => [cellKey(cell), cell]));
  const values = Array.from({ length: end.row - start.row + 1 }, (_, row) =>
    Array.from({ length: end.column - start.column + 1 }, (_, column) => {
      const cell = cells.get(cellKey({ row: row + start.row, column: column + start.column }));
      if (cell?.formula) return { formula: cell.formula, value: cell.value };
      return cell?.value ?? null;
    }));
  return { sheet: tab.name, range, values };
}

const keyText = (value: unknown) => value === null || value === undefined || typeof value === 'object' ? '' : String(value).trim();

/** The rows whose key columns, taken together, are neither in the worksheet nor earlier in the batch. */
export function unseenRows(content: WorkbookContent, name: string | undefined, rows: Matrix, keyColumns: readonly string[]) {
  const tab = worksheet(content, name);
  const columns = keyColumns.map((letter) => bounds(`${letter}1`).start.column);
  const keys = rows.map((line, index) => {
    const key = columns.map((column) => keyText(line[column]));
    if (key.includes('')) throw new OfficeError('invalid-data', `Row ${index + 1} needs a plain value in every key column.`);
    return JSON.stringify(key);
  });
  const cells = new Map(tab.cells.map((cell) => [cellKey(cell), cell]));
  const seen = new Set([...new Set(tab.cells.map(({ row }) => row))]
    .map((row) => JSON.stringify(columns.map((column) => keyText(cells.get(cellKey({ row, column }))?.value)))));
  const values: Matrix = [];
  const skippedRows: number[] = [];
  rows.forEach((line, index) => {
    if (seen.has(keys[index]!)) skippedRows.push(index + 1);
    else values.push(line);
    seen.add(keys[index]!);
  });
  return { values, skippedRows };
}

function preparedOverwrite(tab: Worksheet, edits: SheetCell[]) {
  let { rows, columns } = tab;
  const cells = new Map(tab.cells.map((cell) => [cellKey(cell), cell]));
  for (const cell of edits) {
    checkCoordinates(cell.row, cell.column);
    if (cell.value === null && !cell.formula) cells.delete(cellKey(cell));
    else cells.set(cellKey(cell), cell);
    rows = Math.max(rows, cell.row + 1);
    columns = Math.max(columns, cell.column + 1);
  }
  checkSheetSize({ rows, columns });
  return { rows, columns, cells: [...cells.values()] };
}

type Place = { row: number; column: number; merges: ReturnType<typeof mergedRanges> };

function matrixCell(entry: Matrix[number][number], row: number, column: number): SheetCell {
  return entry !== null && typeof entry === 'object'
    ? { row, column, value: null, formula: entry.formula }
    : { row, column, value: entry };
}

function writeMatrix(tab: Worksheet, matrix: Matrix, start: Place) {
  const cells = matrix.flatMap((line, r) => line.map((entry, c) => matrixCell(entry, start.row + r, start.column + c)));
  assertVisible(start.merges, cells);
  Object.assign(tab, preparedOverwrite(tab, cells));
}

function appendRow(tab: Worksheet, row: number, values: Matrix[number]) {
  values.forEach((value, column) => {
    const cell = matrixCell(value, row, column);
    // Blank positions extend the worksheet dimensions without taking up sparse cell storage.
    if (cell.value !== null || cell.formula) tab.cells.push(cell);
  });
}

function appendMatrix(tab: Worksheet, matrix: Matrix, merges: Place['merges']) {
  const width = matrix.reduce((maximum, line) => Math.max(maximum, line.length), 0);
  // An empty batch has no cell positions to add, even if it contains empty rows.
  if (!width) return;
  // A merge can reach below the last filled row. Start after any merge the append would touch.
  const row = rowPastMerges(merges, tab.rows, { rows: matrix.length, columns: width });
  const last = row + matrix.findLastIndex(line => line.length > 0);
  checkCoordinates(row, 0);
  checkCoordinates(last, width - 1);
  const columns = Math.max(tab.columns, width);
  checkSheetSize({ rows: last + 1, columns });
  // The destination starts after the used rows, so there are no existing cells to index or overwrite.
  matrix.forEach((line, offset) => appendRow(tab, row + offset, line));
  tab.rows = last + 1;
  tab.columns = columns;
}

function applyGridEdits(content: WorkbookContent, edits: SheetEdit[]) {
  const grouped = new Map<string, SheetCell[]>();
  for (const { sheet, ...cell } of edits) {
    const cells = grouped.get(sheet) ?? [];
    cells.push(cell);
    grouped.set(sheet, cells);
  }
  // Validate every destination before a bad later tab can leave an in-place edit partly written.
  const updates = [...grouped].map(([sheet, cells]) => {
    const tab = worksheet(content, sheet);
    assertVisible(mergedRanges(content.workbook.grid, tab.name), cells);
    return { tab, changes: preparedOverwrite(tab, cells) };
  });
  for (const { tab, changes } of updates) Object.assign(tab, changes);
}

function applyCells(content: WorkbookContent, patch: Extract<SheetPatch, { op: 'sheet.edit' | 'sheet.set_range' | 'sheet.add_rows' }>) {
  if (patch.op === 'sheet.edit') {
    applyGridEdits(content, patch.edits);
    return;
  }
  const tab = worksheet(content, patch.sheet);
  const merges = mergedRanges(content.workbook.grid, tab.name);
  if (patch.op === 'sheet.add_rows') return appendMatrix(tab, patch.values, merges);
  const { start, end } = bounds(patch.range);
  if (!patch.range.includes(':')) return writeMatrix(tab, patch.values, { ...start, merges });
  if (patch.values.length !== end.row - start.row + 1 || patch.values.some((row) => row.length !== end.column - start.column + 1)) {
    throw new OfficeError('invalid-range', 'Supply one value per cell in the target range.');
  }
  writeMatrix(tab, patch.values, { ...start, merges });
}

function checkChartRange(range: string) {
  const { start, end } = bounds(range);
  if (end.column === start.column) {
    throw new OfficeError('invalid-range', 'Choose at least two adjacent columns for the chart: labels first, then one column per series.');
  }
}

function addChart(content: WorkbookContent, { op: _op, ...chart }: Extract<SheetPatch, { op: 'sheet.add_chart' }>) {
  checkChartRange(chart.range);
  content.charts.push({ ...chart, sheet: worksheet(content, chart.sheet).name });
}

function updateChart(content: WorkbookContent, { op: _op, chart, ...changes }: Extract<SheetPatch, { op: 'sheet.update_chart' }>) {
  const current = chartAt(content, chart);
  if (changes.range !== undefined) checkChartRange(changes.range);
  const given = Object.fromEntries(Object.entries(changes).filter(([, value]) => value !== undefined));
  content.charts[chart - 1] = { ...current, ...given, sheet: worksheet(content, changes.sheet ?? current.sheet).name };
}

function addSheet({ workbook }: WorkbookContent, name: string, emptyWorksheet: (name: string) => Worksheet) {
  if (workbook.worksheets.some((sheet) => sheet.name.toLowerCase() === name.toLowerCase())) {
    throw new OfficeError('invalid-range', 'Choose a unique worksheet name.');
  }
  workbook.worksheets.push(emptyWorksheet(name));
}

const fixedFormats = { date: 'yyyy-mm-dd', general: 'General' } as const;
const currencies = { USD: '$', EUR: '€', GBP: '£', JPY: '¥', CAD: 'CA$', AUD: 'A$' } as const;

/** A cell range, or whole columns (B:D) or rows (2:5) across the visible grid. */
function formatArea(tab: Worksheet, range: string) {
  const columns = /^([a-z]+):([a-z]+)$/iu.exec(range);
  if (columns) return bounds(`${columns[1]}1:${columns[2]}${Math.max(60, tab.rows + 20)}`);
  const rows = /^([1-9][0-9]*):([1-9][0-9]*)$/u.exec(range);
  if (!rows) return bounds(range);
  const area = bounds(`A${rows[1]}:A${rows[2]}`);
  area.end.column = Math.max(26, tab.columns + 6) - 1;
  return area;
}

const places = (decimals: number) => decimals ? `.${'0'.repeat(decimals)}` : '';

function customPattern(pattern: string | undefined) {
  if (!pattern) throw new OfficeError('invalid-data', 'A custom format needs a pattern such as 0.000 or #,##0 "kg".');
  return pattern;
}

function currencyPattern(currency: FormatPatch['currency'], decimals: number | undefined) {
  return `"${currencies[currency ?? 'USD']}"#,##0${places(decimals ?? (currency === 'JPY' ? 0 : 2))}`;
}

/** Decimal places alone mean a plain number format with that many. */
function numberPattern({ format = 'number', currency, decimals, pattern }: FormatPatch) {
  if (format === 'custom') return customPattern(pattern);
  if (format === 'currency') return currencyPattern(currency, decimals);
  if (format === 'percent') return `0${places(decimals ?? 2)}%`;
  if (format === 'number') return `#,##0${places(decimals ?? 2)}`;
  return fixedFormats[format];
}

function requestedChanges(patch: FormatPatch) {
  const layout = layoutKeys.some((key) => patch[key] !== undefined);
  const repainting = Boolean(patch.clearFormatting || patch.copyFrom !== undefined);
  const numbering = [patch.format, patch.decimals, patch.pattern].some((value) => value !== undefined);
  if (![numbering, layout, repainting, patch.borders].some(Boolean)) {
    throw new OfficeError('invalid-range', 'Supply a number format, a style, borders or a layout change.');
  }
  return { layout, repainting, numbering };
}

async function formatCells(content: WorkbookContent, patch: FormatPatch) {
  const tab = worksheet(content, patch.sheet);
  const { layout, repainting, numbering } = requestedChanges(patch);
  const area = formatArea(tab, patch.range);
  // Stage the grid string so a merge refusal leaves the original formatting intact.
  const staged = { ...content };
  // Removing and copying formatting runs first, so one request can also apply a new format.
  if (repainting) repaint(staged, tab.name, area, patch.copyFrom === undefined ? undefined : bounds(patch.copyFrom));
  if (numbering) staged.workbook = applyNumberFormat(staged.workbook, tab.name, area, numberPattern(patch));
  if (layout) applyLayout(staged, patch, tab.name, area);
  if (patch.borders) await applyBorders(staged, tab.name, { startRow: area.start.row, startColumn: area.start.column,
    endRow: area.end.row, endColumn: area.end.column }, patch.borders);
  content.workbook = staged.workbook;
  return content;
}

const presentationOnly = (patch: SheetPatch) => patch.op === 'sheet.add_chart' || patch.op === 'sheet.update_chart'
  || (patch.op === 'sheet.remove_feature' && patch.feature === 'chart');

async function arrange(content: WorkbookContent, patch: Extract<SheetPatch, { op: 'sheet.copy_range' | 'sheet.fill' }>,
  calculate?: (document: SheetDocument) => Promise<SheetDocument>) {
  const before = calculate && structuredClone(content.workbook.worksheets);
  const next = patch.op === 'sheet.fill' ? await fillRange(content, patch) : await copyRange(content, patch);
  if (calculate) next.workbook = await recalculate({ before, edited: next.workbook, calculate });
  return next;
}

type Calculate = (document: SheetDocument) => Promise<SheetDocument>;

export interface WorkbookPatchOptions {
  /** A trusted native editor may change protection rules but may not overwrite protected content. */
  allowProtectionChanges?: boolean | undefined;
  sheetLimits?: SheetLimits | undefined;
  calculate?: Calculate | undefined;
  /** Keep the edit and replace deleted references with #REF! in surviving formulas. */
  allowBrokenReferences?: boolean | undefined;
  /** Apply changes directly to a caller-owned workbook. */
  inPlace?: boolean | undefined;
}

/**
 * Apply a patch to a copy by default. With inPlace, return the same content object and
 * let the caller retain exclusive ownership until the promise settles. Validation
 * happens before writes where possible. If an in-place patch fails after writing
 * changes (for example, during calculation), those changes remain applied.
 */
export async function patchWorkbook(content: WorkbookContent, patch: SheetPatch, optional: WorkbookPatchOptions | Calculate = {}) {
  // Existing callers can still pass their calculation adapter directly.
  const options = typeof optional === 'function' ? { calculate: optional } : optional;
  const protection = savedSheetProtection(content.workbook.grid);
  // Stage protected edits even in-place so a refusal cannot leave part of a write applied.
  if (protection.size || (patch.op === 'sheet.capture' && options.allowProtectionChanges)) return protectedPatch({ content, patch, options, protection });
  const next = options.inPlace ? content : structuredClone(content);
  return checkedWorkbookPatch(next, patch, options);
}

async function checkedWorkbookPatch(next: WorkbookContent, patch: SheetPatch, options: WorkbookPatchOptions) {
  const limits = { ...sheetLimits, ...options.sheetLimits };
  // A full capture is itself a saved grid. Check the payload before parsing it.
  if (patch.op === 'sheet.capture') checkLimit(limits, 'gridBytes', gridSize(patch.grid));
  const updated = await applyWorkbookPatch(next, patch, options);
  if (patch.op !== 'sheet.capture') updated.workbook = fitEditedGrid(updated.workbook, limits);
  checkWorkbookContent(updated, limits);
  return updated;
}

export function checkWorkbookContent(content: WorkbookContent, limits: SheetLimits) {
  checkLimit(limits, 'gridBytes', gridSize(content.workbook.grid));
  checkWorksheets(limits, content.workbook.worksheets);
  checkWorkbookCharts(content, limits);
}

export function checkWorkbookCharts({ charts }: WorkbookContent, limits: SheetLimits) {
  checkLimit(limits, 'charts', charts.length);
  // Older chart data needs no range parse unless there is a row limit.
  if (limits.chartRows === undefined) return;
  for (const chart of charts) {
    const { start, end } = bounds(chart.range);
    checkLimit(limits, 'chartRows', end.row - start.row + 1);
  }
}

async function protectedPatch({ content, patch, options, protection }: {
  content: WorkbookContent;
  patch: SheetPatch;
  options: WorkbookPatchOptions;
  protection: ReturnType<typeof savedSheetProtection>;
}) {
  let checked = false;
  const check = (draft: WorkbookContent) => {
    enforceSheetProtection({ before: content, after: draft, patch, protection, allowProtectionChanges: options.allowProtectionChanges });
    checked = true;
  };
  const draft = structuredClone(content);
  const calculate = options.calculate;
  const next = await checkedWorkbookPatch(draft, patch, { ...options, calculate: calculate && (workbook => {
    // A calculation adapter receives the edited data only after the command's targets pass.
    check(draft);
    return calculate(workbook);
  }) });
  // The trusted calculation adapter can update cached results after the edit's check.
  if (!checked) check(next);
  return options.inPlace ? Object.assign(content, next) : next;
}

function applyWorkbookPatch(next: WorkbookContent, patch: SheetPatch, options: WorkbookPatchOptions) {
  switch (patch.op) {
    case 'sheet.grid': return applyGridChanges(next, patch);
    case 'sheet.capture': return captureNative(next, patch);
    case 'sheet.format': return formatCells(next, patch);
    case 'sheet.copy_range':
    case 'sheet.fill': return arrange(next, patch, options.calculate);
    case 'sheet.manage_sheet': return manageSheet(next, patch);
    default: return editCells(next, patch, options);
  }
}

async function editCells(next: WorkbookContent, patch: CellPatch, options: WorkbookPatchOptions) {
  const { calculate } = options;
  // An explicit recalculation asks for every result, not only those of an edit.
  const before = calculate && patch.op !== 'sheet.recalc' ? structuredClone(next.workbook.worksheets) : undefined;
  applyPatch(next, patch, options);
  // A chart changes presentation only. Avoid touching cached cell results.
  if (!presentationOnly(patch) && calculate) next.workbook = await recalculate({ before, edited: next.workbook, calculate });
  if (patch.op === 'sheet.recalc' && !calculate) throw new OfficeError('missing-capability', 'No spreadsheet calculation adapter is configured.');
  return next;
}

type CellPatch = Exclude<SheetPatch, { op: 'sheet.capture' | 'sheet.format' | 'sheet.manage_sheet' | 'sheet.grid' | 'sheet.copy_range'
  | 'sheet.fill' }>;

function applyPatch(next: WorkbookContent, patch: CellPatch, options: WorkbookPatchOptions) {
  switch (patch.op) {
    case 'sheet.edit':
    case 'sheet.set_range':
    case 'sheet.add_rows': applyCells(next, patch); break;
    case 'sheet.add_sheet': addSheet(next, patch.name, emptyWorksheet); break;
    case 'sheet.add_chart': addChart(next, patch); break;
    case 'sheet.update_chart': updateChart(next, patch); break;
    case 'sheet.delete_rows':
    case 'sheet.delete_columns': deleteSpan({ content: next, patch }, options); break;
    case 'sheet.recalc': break;
    default: applyFeaturePatch(next, patch); break;
  }
}

function captureNative(next: WorkbookContent, { grid, spans }: Extract<SheetPatch, { op: 'sheet.capture' }>) {
  const previous = next.workbook;
  const savedGrid = previous.format === 'xlsx' ? captureNamedRangeDeletions(grid, previous.grid, spans) : grid;
  const workbook = captureWorkbook(savedGrid, previous.format);
  assertGridVisibility(workbookGrid(savedGrid), workbook.worksheets);
  next.charts = capturedCharts(next.charts, spans ?? [], previous, workbook);
  next.workbook = workbook;
  return next;
}
