import type { Cell, ConditionalFormattingRule, DataValidation, Workbook, Worksheet } from 'exceljs';
import type { IWorkbookData } from '@univerjs/core';
import {
  canExportImage, cellRange, commentText, newId, notesByCell, rangeAddress, sheetFeatures, updateSheetResource,
  type CommentData, type ConditionalRule, type DrawingSheet, type FeatureRange, type FilterData, type NoteData, type TableSheet,
  type ValidationRule,
} from './features.js';
import { parsePoint } from './references.js';

/**
 * The grid's add-on data in XLSX terms. A kind of data is "owned" once import has read all of it into the
 * grid: export then rewrites that kind from the grid. A kind that import could not read completely is left
 * in the original file untouched, so nothing is lost or doubled.
 */
export type OwnedKind = 'filter' | 'conditional' | 'validation' | 'note' | 'link' | 'image' | 'table';
type Grid = Partial<IWorkbookData>;
type ConditionalSheet = Worksheet & { conditionalFormattings?: { ref: string; rules: ConditionalFormattingRule[] }[] };

const comparisons = ['greaterThan', 'greaterThanOrEqual', 'lessThan', 'lessThanOrEqual', 'equal', 'notEqual', 'between'] as const;
const textRules = { containsText: 'containsText', notContainsText: 'notContainsText', beginsWith: 'beginsWith', endsWith: 'endsWith' } as const;

function argb(color: unknown) {
  const rgb = (color as { rgb?: unknown } | undefined)?.rgb;
  if (typeof rgb !== 'string') return undefined;
  const hex = /^#([\da-f]{6})$/iu.exec(rgb)?.[1];
  if (hex) return { argb: `FF${hex.toUpperCase()}` };
  const parts = /^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/iu.exec(rgb)?.slice(1).map(Number);
  return parts && { argb: `FF${parts.map(part => part.toString(16).padStart(2, '0')).join('').toUpperCase()}` };
}

function rgbOf(color: unknown) {
  const value = (color as { argb?: unknown } | undefined)?.argb;
  return typeof value === 'string' && /^[\da-f]{8}$/iu.test(value) ? { rgb: `#${value.slice(2)}` } : undefined;
}

function excelRuleStyle(style: Record<string, unknown> = {}) {
  const fill = argb(style.bg);
  const color = argb(style.cl);
  return {
    ...(fill && { fill: { type: 'pattern' as const, pattern: 'solid' as const, bgColor: fill, fgColor: fill } }),
    ...((color || style.bl !== undefined) && { font: { ...(color && { color }), ...(style.bl !== undefined && { bold: style.bl === 1 }) } }),
  };
}

const quoted = (value: unknown) => `"${String(value).replaceAll('"', '""')}"`;

function excelTextFormula(operator: string, value: string, cell: string) {
  if (operator === 'containsText') return `NOT(ISERROR(SEARCH(${quoted(value)},${cell})))`;
  if (operator === 'notContainsText') return `ISERROR(SEARCH(${quoted(value)},${cell}))`;
  if (operator === 'beginsWith') return `LEFT(${cell},${value.length})=${quoted(value)}`;
  return `RIGHT(${cell},${value.length})=${quoted(value)}`;
}

type RuleFields = Record<string, any>;
type ExcelStyle = ReturnType<typeof excelRuleStyle>;
type Highlight = { data: RuleFields; priority: number; style: ExcelStyle; first: FeatureRange; corner: string };

function excelColorScale(data: RuleFields, priority: number) {
  const stops = [...data.config].sort((a: any, b: any) => a.index - b.index);
  return { type: 'colorScale', priority, cfvo: stops.map((stop: any) => ({ type: stop.value.type, value: stop.value.value })),
    color: stops.map((stop: any) => argb({ rgb: stop.color }) ?? { argb: 'FFFFFFFF' }) } as ConditionalFormattingRule;
}

function excelDataBar(data: RuleFields, priority: number) {
  return { type: 'dataBar', priority, gradient: data.config.isGradient !== false,
    cfvo: [{ type: data.config.min.type, value: data.config.min.value }, { type: data.config.max.type, value: data.config.max.value }],
    color: argb({ rgb: data.config.positiveColor }) } as unknown as ConditionalFormattingRule;
}

function numberHighlight({ data, priority, style }: Highlight) {
  if (!comparisons.includes(data.operator)) return undefined;
  const formulae = Array.isArray(data.value) ? data.value : [data.value];
  return { type: 'cellIs', priority, style, operator: data.operator, formulae } as ConditionalFormattingRule;
}

function textHighlight({ data, priority, style, corner }: Highlight) {
  if (data.operator in textRules) {
    const formulae = [excelTextFormula(data.operator, String(data.value), corner)];
    // Excel's own containsText rule keeps its text; the other text tests are stored as formulas.
    return (data.operator === 'containsText'
      ? { type: 'containsText', priority, style, operator: 'containsText', text: String(data.value), formulae }
      : { type: 'expression', priority, style, formulae }) as ConditionalFormattingRule;
  }
  if (data.operator !== 'equal' && data.operator !== 'notEqual') return undefined;
  return { type: 'cellIs', priority, style, operator: data.operator, formulae: [quoted(data.value)] } as ConditionalFormattingRule;
}

function countHighlight({ data, priority, style, first, corner }: Highlight) {
  const count = `COUNTIF(${first ? rangeAddress(first).replace(/([A-Z]+)(\d+)/gu, '$$$1$$$2') : corner},${corner})`;
  return { type: 'expression', priority, style, formulae: [`${count}${data.subType === 'duplicateValues' ? '>1' : '=1'}`] } as ConditionalFormattingRule;
}

function formulaHighlight({ data, priority, style }: Highlight) {
  return { type: 'expression', priority, style, formulae: [String(data.value).replace(/^=/u, '')] } as ConditionalFormattingRule;
}

const highlights: ReadonlyMap<string, (highlight: Highlight) => ConditionalFormattingRule | undefined> = new Map([
  ['number', numberHighlight], ['text', textHighlight], ['duplicateValues', countHighlight], ['uniqueValues', countHighlight],
  ['formula', formulaHighlight],
]);

function excelConditional(rule: ConditionalRule, priority: number): ConditionalFormattingRule | undefined {
  const data = rule.rule as RuleFields;
  if (data.type === 'colorScale') return excelColorScale(data, priority);
  if (data.type === 'dataBar') return excelDataBar(data, priority);
  if (data.type !== 'highlightCell') return undefined;
  const first = rule.ranges[0]!;
  const corner = rangeAddress(cellRange(first.startRow, first.startColumn));
  return highlights.get(data.subType)?.({ data, priority, style: excelRuleStyle(data.style), first, corner });
}

const validationTypes: ReadonlySet<string> = new Set(['list', 'listMultiple', 'whole', 'decimal', 'date', 'textLength', 'custom', 'checkbox']);

function listFormula(formula: string) {
  if (formula.startsWith('=')) return formula.slice(1);
  let values = formula.split(',');
  try {
    const parsed: unknown = JSON.parse(formula);
    if (Array.isArray(parsed)) values = parsed.map(String);
  } catch (error) {
    // A comma-separated list, the grid's older form.
    if (!(error instanceof SyntaxError)) throw error;
  }
  return quoted(values.join(','));
}

function excelValidation(rule: ValidationRule): DataValidation | undefined {
  if (!validationTypes.has(rule.type)) return undefined;
  if (rule.type === 'checkbox') return { type: 'list', allowBlank: true, formulae: ['"TRUE,FALSE"'] };
  const list = rule.type === 'list' || rule.type === 'listMultiple';
  const formulae = [rule.formula1, rule.formula2].filter((value): value is string => Boolean(value));
  if (!formulae.length) return undefined;
  const error = rule.error;
  return {
    type: (list ? 'list' : rule.type) as DataValidation['type'], allowBlank: true,
    ...(rule.operator && { operator: rule.operator as NonNullable<DataValidation['operator']> }),
    formulae: list ? [listFormula(formulae[0]!)] : formulae.map(value => value.replace(/^=/u, '')),
    ...(typeof error === 'string' && { showErrorMessage: true, error }),
  };
}

function forEachAddress({ startRow, endRow, startColumn, endColumn }: FeatureRange, visit: (row: number, column: number) => void) {
  // A whole-column rule would otherwise create a million cells.
  for (let row = startRow; row <= Math.min(endRow, startRow + 10_000); row++) {
    for (let column = startColumn; column <= endColumn; column++) visit(row + 1, column + 1);
  }
}

/** ExcelJS has no way to remove a note: its setter always makes one, and the cell caches the old one in its model. */
function removeNote(cell: Cell) {
  const internal = cell as unknown as { _comment?: unknown; _value: { model: { comment?: unknown } } };
  delete internal._comment;
  delete internal._value.model.comment;
}

function clearOwned(sheet: Worksheet, owned: ReadonlySet<OwnedKind>) {
  const internal = sheet as unknown as { conditionalFormattings: unknown[]; _media: { type: string }[]; dataValidations: { model: object } };
  if (owned.has('filter')) sheet.autoFilter = null as never;
  if (owned.has('conditional')) internal.conditionalFormattings = [];
  if (owned.has('validation')) internal.dataValidations.model = {};
  if (owned.has('image')) internal._media = internal._media.filter(media => media.type !== 'image');
  if (owned.has('table')) for (const table of sheet.getTables() as unknown as { name?: string; table?: { name: string } }[]) {
    sheet.removeTable(table.table?.name ?? table.name!);
  }
  sheet.eachRow(row => row.eachCell(cell => {
    if (owned.has('note') && cell.note) removeNote(cell);
    const value = cell.value;
    if (owned.has('link') && value && typeof value === 'object' && 'hyperlink' in value) cell.value = value.text;
  }));
}

function excelLink(grid: Grid, url: string) {
  const internal = /^#gid=([^&]+)(?:&range=(.+))?$/u.exec(url);
  if (!internal) return url;
  const name = grid.sheets?.[internal[1]!]?.name;
  return name === undefined ? url : `#'${name.replaceAll("'", "''")}'!${internal[2] ?? 'A1'}`;
}

function applyNotes(grid: Grid, sheet: Worksheet, notes: NoteData[], comments: CommentData[]) {
  const texts = new Map<string, string[]>();
  const add = (address: string, text: string) => texts.set(address, [...texts.get(address) ?? [], text]);
  for (const note of notes) add(rangeAddress(cellRange(note.row, note.col)), note.note);
  for (const thread of comments) {
    for (const comment of [thread, ...thread.children ?? []]) add(thread.ref, `Comment: ${commentText(comment)}`);
  }
  for (const [address, lines] of texts) {
    const cell = sheet.getCell(address);
    const existing = typeof cell.note === 'string' ? [cell.note] : [];
    cell.note = [...existing, ...lines].join('\n');
  }
}

function applyTables(sheet: Worksheet, tables: TableSheet['tables']) {
  for (const table of tables) {
    const { startRow, startColumn, endRow, endColumn } = table.range;
    const columns = table.columns.slice(0, endColumn - startColumn + 1);
    const rows = Array.from({ length: endRow - startRow }, (_row, row) =>
      columns.map((_column, column) => sheet.getCell(startRow + row + 2, startColumn + column + 1).value));
    if (!rows.length) continue;
    sheet.addTable({ name: table.name.replace(/[^\p{L}\p{N}_]/gu, '_'), ref: rangeAddress(cellRange(startRow, startColumn)), headerRow: true,
      style: { theme: 'TableStyleMedium2', showRowStripes: true },
      columns: columns.map(column => ({ name: column.displayName, filterButton: true })), rows });
  }
}

function applyImages(workbook: Workbook, sheet: Worksheet, images: ReturnType<typeof sheetFeatures>['images']) {
  for (const image of images) {
    if (!canExportImage(image) || !image.sheetTransform) continue;
    const extension = /^data:image\/(png|jpeg|gif)/u.exec(image.source!)![1] as 'png' | 'jpeg' | 'gif';
    const id = workbook.addImage({ base64: image.source!, extension });
    const { from } = image.sheetTransform;
    sheet.addImage(id, { tl: { col: from.column, row: from.row } as never,
      ext: { width: image.transform?.width ?? 240, height: image.transform?.height ?? 160 } });
  }
}

type Features = ReturnType<typeof sheetFeatures>;

function applyFilter(sheet: Worksheet, { filter, tables }: Features) {
  if (!filter) return;
  const address = rangeAddress(filter.ref);
  if (!tables.some(table => rangeAddress(table.range) === address)) sheet.autoFilter = address;
}

function applyConditional(sheet: Worksheet, rules: ConditionalRule[]) {
  for (const [index, rule] of rules.entries()) {
    const excel = excelConditional(rule, index + 1);
    if (excel) sheet.addConditionalFormatting({ ref: rule.ranges.map(rangeAddress).join(' '), rules: [excel] });
  }
}

function applyValidation(sheet: Worksheet, rules: ValidationRule[]) {
  for (const rule of rules) {
    const excel = excelValidation(rule);
    if (excel) for (const range of rule.ranges) forEachAddress(range, (row, column) => { sheet.getCell(row, column).dataValidation = excel; });
  }
}

function applyLinks(grid: Grid, sheet: Worksheet, links: Features['links']) {
  const linked = new Set<string>();
  for (const link of links) {
    const cell: Cell = sheet.getCell(link.row + 1, link.column + 1);
    const key = `${link.row}:${link.column}`;
    if (linked.has(key) || cell.formula) continue;
    linked.add(key);
    const value = cell.value;
    cell.value = { text: typeof value === 'string' ? value : link.label, hyperlink: excelLink(grid, link.url) };
  }
}

export function applySheetFeatures(workbook: Workbook, sheet: Worksheet, grid: Grid, sheetId: string, hasOriginal: boolean) {
  const owned = new Set<OwnedKind>(hasOriginal ? (grid.custom?.xlsxFeatures as OwnedKind[] | undefined) ?? [] : []);
  if (owned.size) clearOwned(sheet, owned);
  const data = sheetFeatures(grid, sheetId);
  applyFilter(sheet, data);
  applyConditional(sheet, data.conditional);
  applyValidation(sheet, data.validation);
  applyNotes(grid, sheet, data.notes, data.comments);
  applyLinks(grid, sheet, data.links);
  applyTables(sheet, data.tables);
  applyImages(workbook, sheet, data.images);
}

/** Cells that share a rule become rectangles: runs down each column, then runs across equal columns. */
function coalesce(cells: { row: number; column: number }[]): FeatureRange[] {
  const runs: FeatureRange[] = [];
  for (const { row, column } of [...cells].sort((a, b) => a.column - b.column || a.row - b.row)) {
    const last = runs.at(-1);
    if (last && last.startColumn === column && last.endRow === row - 1) last.endRow = row;
    else runs.push(cellRange(row, column));
  }
  const ranges: FeatureRange[] = [];
  for (const run of runs) {
    const match = ranges.find(range => range.startRow === run.startRow && range.endRow === run.endRow && range.endColumn === run.startColumn - 1);
    if (match) match.endColumn = run.endColumn;
    else ranges.push({ ...run });
  }
  return ranges;
}

function areaOf(address: string): FeatureRange | undefined {
  const [first = '', last = first] = address.split(':');
  const start = parsePoint(first);
  const end = parsePoint(last);
  if (start.row === undefined || start.column === undefined || end.row === undefined || end.column === undefined) return undefined;
  return { startRow: start.row, startColumn: start.column, endRow: end.row, endColumn: end.column };
}

const placed = (range: FeatureRange, sheetId: string) => ({ ...range, unitId: 'workbook', sheetId, rangeType: 0 });

function importedStyle(style: any) {
  const bg = rgbOf(style.fill?.bgColor) ?? rgbOf(style.fill?.fgColor);
  const cl = rgbOf(style.font?.color);
  const grid = { ...(bg && { bg }), ...(cl && { cl }), ...(style.font?.bold && { bl: 1 }) };
  return Object.keys(grid).length ? grid : undefined;
}

function comparisonValue(rule: any) {
  const values: number[] = (rule.formulae ?? []).map(Number);
  if (!values.length || values.some(value => !Number.isFinite(value))) return undefined;
  return rule.operator === 'between' ? values : values[0];
}

function importConditional(rule: any): Record<string, unknown> | undefined {
  const style = importedStyle(rule.style ?? {});
  if (!style) return undefined;
  if (rule.type === 'containsText' && typeof rule.text === 'string') {
    return { type: 'highlightCell', subType: 'text', operator: 'containsText', value: rule.text, style };
  }
  if (rule.type !== 'cellIs' || !comparisons.includes(rule.operator)) return undefined;
  const value = comparisonValue(rule);
  return value === undefined ? undefined : { type: 'highlightCell', subType: 'number', operator: rule.operator, style, value };
}

/** A quoted literal list becomes the grid's JSON list; anything else stays a formula. */
function importedList(type: string, formula: string) {
  const literal = type === 'list' && /^"(.*)"$/su.exec(formula)?.[1];
  return typeof literal === 'string' ? JSON.stringify(literal.replaceAll('""', '"').split(',')) : `=${formula}`;
}

function importValidation(rule: any): Omit<ValidationRule, 'uid' | 'ranges'> | undefined {
  if (!['list', 'whole', 'decimal', 'textLength', 'custom'].includes(rule.type)) return undefined;
  const formulae: unknown[] = rule.formulae ?? [];
  if (!formulae.length || !formulae.every(value => typeof value === 'string' || typeof value === 'number')) return undefined;
  const text = formulae.map(String);
  return {
    type: rule.type, ...(rule.operator && { operator: rule.operator }),
    formula1: importedList(rule.type, text[0]!),
    ...(text[1] !== undefined && { formula2: text[1] }),
    ...(rule.type === 'list' && { showDropDown: true }),
    ...(typeof rule.error === 'string' && { error: rule.error }),
  };
}

type Imported = { kind: OwnedKind; apply: () => void }[];
/** One sheet being read: what was found, to apply, and which kinds could not be read completely. */
type Reading = { grid: Grid; sheet: Worksheet; sheetId: string; found: Imported; unreadable: Set<OwnedKind> };

function readFilter({ grid, sheet, sheetId, found, unreadable }: Reading) {
  const auto = sheet.autoFilter as unknown;
  if (!auto) return;
  const range = typeof auto === 'string' ? areaOf(auto) : undefined;
  if (range) found.push({ kind: 'filter', apply: () => updateSheetResource<FilterData>(grid, 'filter', sheetId,
    () => ({ ref: placed(range, sheetId), filterColumns: [], cachedFilteredOut: [] })) });
  else unreadable.add('filter');
}

function readConditional({ grid, sheet, sheetId, found, unreadable }: Reading) {
  const conditional: ConditionalRule[] = [];
  for (const entry of (sheet as ConditionalSheet).conditionalFormattings ?? []) {
    const ranges = entry.ref.split(' ').map(areaOf);
    for (const source of entry.rules) {
      const rule = importConditional(source);
      if (!rule || ranges.some(range => !range)) unreadable.add('conditional');
      else conditional.push({ cfId: newId(), stopIfTrue: false, rule: rule as ConditionalRule['rule'], ranges: ranges.map(range => placed(range!, sheetId)) });
    }
  }
  if (conditional.length) found.push({ kind: 'conditional', apply: () => updateSheetResource(grid, 'conditional', sheetId, () => conditional) });
}

type ImportedValidation = { rule: Omit<ValidationRule, 'uid' | 'ranges'>; cells: { row: number; column: number }[] };

function groupValidation(validations: Map<string, ImportedValidation>, rule: ImportedValidation['rule'], at: FeatureRange) {
  const key = JSON.stringify(rule);
  const entry = validations.get(key) ?? { rule, cells: [] };
  entry.cells.push({ row: at.startRow, column: at.startColumn });
  validations.set(key, entry);
}

function readValidations({ grid, sheet, sheetId, found, unreadable }: Reading) {
  const validations = new Map<string, ImportedValidation>();
  const model = (sheet as unknown as { dataValidations?: { model?: Record<string, unknown> } }).dataValidations?.model ?? {};
  for (const [address, source] of Object.entries(model)) {
    const rule = source ? importValidation(source) : undefined;
    const at = areaOf(address);
    if (!rule || !at) unreadable.add('validation');
    else groupValidation(validations, rule, at);
  }
  if (validations.size) found.push({ kind: 'validation', apply: () => updateSheetResource<ValidationRule[]>(grid, 'validation', sheetId,
    () => [...validations.values()].map(({ rule, cells }) =>
      ({ ...rule, uid: newId(), ranges: coalesce(cells).map(range => placed(range, sheetId)) }) as unknown as ValidationRule)) });
}

function readSheetFeatures(grid: Grid, workbook: Workbook, sheet: Worksheet, sheetId: string, unreadable: Set<OwnedKind>): Imported {
  const reading: Reading = { grid, sheet, sheetId, found: [], unreadable };
  readFilter(reading);
  readConditional(reading);
  readValidations(reading);
  readCells(reading);
  readImages(reading, workbook);
  if (sheet.getTables().length) readTables(grid, sheet, sheetId, reading.found, unreadable);
  return reading.found;
}

type ImportedLink = { row: number; column: number; url: string; label: string };

function noteText(note: unknown) {
  return typeof note === 'string' ? note : (note as { texts?: { text: string }[] } | undefined)?.texts?.map(part => part.text).join('');
}

function readLink(cell: Cell, row: number, column: number, links: ImportedLink[], unreadable: Set<OwnedKind>) {
  const value = cell.value;
  if (!value || typeof value !== 'object' || !('hyperlink' in value)) return;
  const label = typeof value.text === 'string' ? value.text : '';
  if (label && /^(?:https?:|mailto:)/iu.test(value.hyperlink)) links.push({ row, column, url: value.hyperlink, label });
  else unreadable.add('link');
}

function writeLink(grid: Grid, sheetId: string, link: ImportedLink) {
  const row = ((grid.sheets![sheetId]!.cellData ??= {})[link.row] ??= {});
  const { v: _value, t: _type, ...style } = row[link.column] ?? {};
  row[link.column] = { ...style, p: { id: 'd', documentStyle: {}, body: { dataStream: `${link.label}\r\n`,
    paragraphs: [{ startIndex: link.label.length }], customRanges: [{ rangeType: 0, rangeId: newId(), properties: { url: link.url },
      startIndex: 0, endIndex: link.label.length - 1 }] } } as never };
}

function readCells({ grid, sheet, sheetId, found, unreadable }: Reading) {
  const notes: NoteData[] = [];
  const links: ImportedLink[] = [];
  sheet.eachRow((line, row) => line.eachCell((cell, column) => {
    const text = noteText(cell.note);
    if (text) notes.push({ id: newId(), row: row - 1, col: column - 1, width: 160, height: 80, note: text });
    readLink(cell, row - 1, column - 1, links, unreadable);
  }));
  if (notes.length) found.push({ kind: 'note', apply: () => updateSheetResource(grid, 'note', sheetId, () => notesByCell(notes)) });
  if (links.length) found.push({ kind: 'link', apply: () => { for (const link of links) writeLink(grid, sheetId, link); } });
}

type SheetImage = ReturnType<NonNullable<Worksheet['getImages']>>[number];
type Point = { nativeCol: number; nativeRow: number };

function imageBytes(media: ReturnType<Workbook['getImage']> | undefined) {
  const extension = media?.extension;
  const bytes = media?.buffer ? Buffer.from(media.buffer as ArrayBuffer) : undefined;
  if (!bytes || !extension || !['png', 'jpeg', 'gif'].includes(extension)) return undefined;
  return { extension, bytes };
}

/** A picture anchored by two cells takes their span at the default cell size. */
function imageSize(range: SheetImage['range']) {
  const tl = range.tl as Point;
  const br = range.br as Point | undefined;
  const ext = (range as { ext?: { width: number; height: number } }).ext;
  return {
    width: ext?.width ?? Math.max(1, (br?.nativeCol ?? tl.nativeCol + 3) - tl.nativeCol) * 88,
    height: ext?.height ?? Math.max(1, (br?.nativeRow ?? tl.nativeRow + 6) - tl.nativeRow) * 24,
  };
}

/** The grid's drawing for one picture, or undefined when the file's picture cannot be shown. */
function importedDrawing(workbook: Workbook, image: SheetImage, sheetId: string): DrawingSheet['data'][string] | undefined {
  const media = imageBytes(workbook.getImage(Number(image.imageId)));
  if (!media) return undefined;
  const tl = image.range.tl as unknown as Point;
  const { width, height } = imageSize(image.range);
  const from = { row: tl.nativeRow, column: tl.nativeCol, rowOffset: 0, columnOffset: 0 };
  const to = { row: tl.nativeRow + Math.floor(height / 24), column: tl.nativeCol + Math.floor(width / 88), rowOffset: 0, columnOffset: 0 };
  return { unitId: 'workbook', subUnitId: sheetId, drawingId: newId(), drawingType: 0, imageSourceType: 'BASE64',
    source: `data:image/${media.extension};base64,${media.bytes.toString('base64')}`,
    transform: { left: 46 + from.column * 88, top: 20 + from.row * 24, width, height, angle: 0 },
    sheetTransform: { from, to }, axisAlignSheetTransform: { from, to } };
}

function readImages({ grid, sheet, sheetId, found, unreadable }: Reading, workbook: Workbook) {
  const images = sheet.getImages?.() ?? [];
  if (!images.length) return;
  const drawings: DrawingSheet = { data: {}, order: [] };
  for (const image of images) {
    const drawing = importedDrawing(workbook, image, sheetId);
    if (!drawing) { unreadable.add('image'); return; }
    drawings.order.push(drawing.drawingId);
    drawings.data[drawing.drawingId] = drawing;
  }
  found.push({ kind: 'image', apply: () => updateSheetResource(grid, 'image', sheetId, () => drawings) });
}

function readTables(grid: Grid, sheet: Worksheet, sheetId: string, found: Imported, unreadable: Set<OwnedKind>) {
  const tables: TableSheet['tables'] = [];
  for (const source of sheet.getTables() as unknown as { table?: any }[]) {
    const table = source.table;
    const range = table && areaOf(table.tableRef ?? table.ref);
    if (!range || table.totalsRow || table.headerRow === false) { unreadable.add('table'); return; }
    tables.push({ id: newId(), name: table.name, range: placed(range, sheetId), filters: { tableColumnFilterList: [] },
      options: { showHeader: true, showFooter: false, showAutoFilter: true, tableStyleId: 'table-default-0' },
      columns: table.columns.map((column: { name: string }) => ({ id: newId(), displayName: column.name, dataType: 'string', formula: '',
        showFilterButton: true, meta: {}, style: {} })) });
  }
  found.push({ kind: 'table', apply: () => updateSheetResource<TableSheet>(grid, 'table', sheetId, () => ({ tables, tableFilteredOutRows: [] })) });
}

/** Reads the workbook's add-ons into the grid and records which kinds the grid now owns. */
export function importFeatures(grid: Grid, workbook: Workbook, skipped: readonly OwnedKind[] = []) {
  const unreadable = new Set<OwnedKind>(skipped);
  const found = (grid.sheetOrder ?? []).flatMap((id, index) => {
    const sheet = workbook.worksheets[index];
    return sheet ? readSheetFeatures(grid, workbook, sheet, id, unreadable) : [];
  });
  for (const entry of found) if (!unreadable.has(entry.kind)) entry.apply();
  const all: OwnedKind[] = ['filter', 'conditional', 'validation', 'note', 'link', 'image', 'table'];
  grid.custom = { ...grid.custom, xlsxFeatures: all.filter(kind => !unreadable.has(kind)) };
}
