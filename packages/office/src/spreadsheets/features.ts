import type { ICellData, IWorkbookData, IWorksheetData } from '@univerjs/core';
import { OfficeError } from '../core/errors.js';
import { columnName } from './merges.js';
import { parsePoint } from './references.js';
import { workbookGrid } from './workbook.js';

/**
 * The data the grid's add-ons keep in the saved workbook: filters, conditional formats, validation, notes,
 * comments, tables and pictures live in `resources`; links live in the linked cell's rich text.
 */
export const resourceNames = {
  filter: 'SHEET_FILTER_PLUGIN',
  conditional: 'SHEET_CONDITIONAL_FORMATTING_PLUGIN',
  validation: 'SHEET_DATA_VALIDATION_PLUGIN',
  note: 'SHEET_NOTE_PLUGIN',
  comment: 'SHEET_UNIVER_THREAD_COMMENT_PLUGIN',
  table: 'SHEET_TABLE_PLUGIN',
  image: 'SHEET_DRAWING_PLUGIN',
} as const;

export type FeatureKind = keyof typeof resourceNames | 'link';
export type FeatureRange = { startRow: number; startColumn: number; endRow: number; endColumn: number };

export type FilterData = { ref: FeatureRange; filterColumns?: unknown[]; cachedFilteredOut?: number[] };
export type RuleData = { ranges: FeatureRange[]; [key: string]: unknown };
export type ConditionalRule = RuleData & { cfId: string; stopIfTrue?: boolean; rule: Record<string, unknown> & { type: string } };
export type ValidationRule = RuleData & { uid: string; type: string; formula1?: string; formula2?: string; operator?: string };
export type NoteData = { id: string; row: number; col: number; width: number; height: number; note: string; show?: boolean };
export type CommentData = { id: string; threadId: string; ref: string; text?: { dataStream?: string }; children?: CommentData[]; [key: string]: unknown };
export type TableColumn = { id: string; displayName: string; [key: string]: unknown };
export type TableData = { id: string; name: string; range: FeatureRange; columns: TableColumn[]; [key: string]: unknown };
export type TableSheet = { tables: TableData[]; tableFilteredOutRows?: number[] };
export type Anchor = { row: number; column: number; rowOffset: number; columnOffset: number };
export type DrawingData = { drawingId: string; source?: string; imageSourceType?: string;
  transform?: { width?: number; height?: number; [key: string]: unknown };
  sheetTransform?: { from: Anchor; to: Anchor }; [key: string]: unknown };
export type DrawingSheet = { data: Record<string, DrawingData>; order: string[] };

export type SheetFeatures = {
  filter?: FilterData | undefined; conditional: ConditionalRule[]; validation: ValidationRule[]; notes: NoteData[];
  comments: CommentData[]; tables: TableData[]; images: DrawingData[]; links: { row: number; column: number; url: string; label: string }[];
};

type Grid = Partial<IWorkbookData>;
type BySheet = Record<string, unknown>;

export function readResource(grid: Grid, kind: keyof typeof resourceNames): BySheet {
  const data = grid.resources?.find(entry => entry.name === resourceNames[kind])?.data;
  if (!data) return {};
  try {
    const parsed: unknown = JSON.parse(data);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as BySheet : {};
  } catch (cause) {
    throw new OfficeError('bad-format', `The saved ${kind} data in this spreadsheet is damaged.`, { cause });
  }
}

export function writeResource(grid: Grid, kind: keyof typeof resourceNames, bySheet: BySheet) {
  const name = resourceNames[kind];
  grid.resources = [...(grid.resources ?? []).filter(entry => entry.name !== name), { name, data: JSON.stringify(bySheet) }];
}

/** Changes one sheet's entry and drops it when nothing is left. */
export function updateSheetResource<T>(grid: Grid, kind: keyof typeof resourceNames, sheetId: string, change: (current: T | undefined) => T | undefined) {
  const bySheet = readResource(grid, kind);
  const next = change(bySheet[sheetId] as T | undefined);
  if (next === undefined) delete bySheet[sheetId];
  else bySheet[sheetId] = next;
  writeResource(grid, kind, bySheet);
}

function cellLinks(cell: ICellData | undefined) {
  const body = cell?.p?.body;
  return (body?.customRanges ?? []).flatMap(range => {
    const url = (range.properties as { url?: unknown } | undefined)?.url;
    return typeof url === 'string' ? [{ url, label: body!.dataStream.slice(range.startIndex, range.endIndex + 1) }] : [];
  });
}

function tabLinks(tab: Partial<IWorksheetData>) {
  const links: SheetFeatures['links'] = [];
  for (const [row, cells] of Object.entries(tab.cellData ?? {})) {
    for (const [column, cell] of Object.entries(cells as Record<string, ICellData | undefined>)) {
      for (const link of cellLinks(cell)) links.push({ row: Number(row), column: Number(column), ...link });
    }
  }
  return links;
}

function sheetImages(drawings: DrawingSheet | undefined) {
  if (!drawings) return [];
  return (drawings.order ?? Object.keys(drawings.data ?? {})).flatMap(id => drawings.data?.[id] ?? []);
}

export function sheetFeatures(grid: Grid, sheetId: string): SheetFeatures {
  const entry = <T>(kind: keyof typeof resourceNames) => readResource(grid, kind)[sheetId] as T | undefined;
  const notes = Object.values(entry<Record<string, Record<string, NoteData>>>('note') ?? {}).flatMap(row => Object.values(row));
  return {
    filter: entry<FilterData>('filter'), conditional: entry<ConditionalRule[]>('conditional') ?? [],
    validation: entry<ValidationRule[]>('validation') ?? [], notes, comments: entry<CommentData[]>('comment') ?? [],
    tables: entry<TableSheet>('table')?.tables ?? [], images: sheetImages(entry<DrawingSheet>('image')),
    links: tabLinks(grid.sheets?.[sheetId] ?? {}),
  };
}

export function rangeAddress({ startRow, startColumn, endRow, endColumn }: FeatureRange) {
  const first = `${columnName(startColumn)}${startRow + 1}`;
  const last = `${columnName(endColumn)}${endRow + 1}`;
  return first === last ? first : `${first}:${last}`;
}

export const intersects = (a: FeatureRange, b: FeatureRange) =>
  a.startRow <= b.endRow && b.startRow <= a.endRow && a.startColumn <= b.endColumn && b.startColumn <= a.endColumn;

/** What a reader, such as an assistant, can act on. Picture bytes and internal ids stay out. */
export function describeFeatures(grid: Grid, sheetId: string) {
  const data = sheetFeatures(grid, sheetId);
  const ranges = (rules: RuleData[]) => rules.flatMap(rule => rule.ranges.map(rangeAddress));
  const summary = {
    ...(data.filter && { filter: rangeAddress(data.filter.ref) }),
    ...(data.conditional.length && { conditionalFormats: ranges(data.conditional) }),
    ...(data.validation.length && { validation: data.validation.flatMap(rule => rule.ranges.map(range => ({ range: rangeAddress(range), type: rule.type }))) }),
    ...(data.notes.length && { notes: data.notes.map(note => ({ cell: rangeAddress(cellRange(note.row, note.col)), text: note.note })) }),
    ...(data.comments.length && { comments: data.comments.map(comment => ({ cell: comment.ref, text: commentText(comment),
      replies: (comment.children ?? []).map(commentText) })) }),
    ...(data.tables.length && { tables: data.tables.map(table => ({ name: table.name, range: rangeAddress(table.range) })) }),
    ...(data.images.length && { pictures: data.images.map(image => ({
      cell: image.sheetTransform ? rangeAddress(cellRange(image.sheetTransform.from.row, image.sheetTransform.from.column)) : 'A1' })) }),
    ...(data.links.length && { links: data.links.map(link => ({ cell: rangeAddress(cellRange(link.row, link.column)), url: link.url })) }),
  };
  return Object.keys(summary).length ? summary : undefined;
}

export const cellRange = (row: number, column: number): FeatureRange => ({ startRow: row, startColumn: column, endRow: row, endColumn: column });

export const commentText = (comment: CommentData) => (comment.text?.dataStream ?? '').replace(/\r?\n$/u, '');

export function commentPoint(comment: CommentData) {
  const { row = 0, column = 0 } = parsePoint(comment.ref);
  return { row, column };
}

type Span = { axis: 'row' | 'column'; action: 'insert' | 'delete'; from: number; to: number };

/** Where first..last end up, or null when a delete removes all of it. */
function movedLine({ action, from, to }: Span, first: number, last: number): [number, number] | null {
  const count = to - from + 1;
  if (action === 'insert') return [first >= from ? first + count : first, last >= from ? last + count : last];
  if (first >= from && last <= to) return null;
  return [first < from ? first : Math.max(from, first - count), last > to ? last - count : Math.min(last, from - 1)];
}

function movedRange(span: Span, range: FeatureRange): FeatureRange | null {
  const [start, end] = span.axis === 'row' ? ['startRow', 'endRow'] as const : ['startColumn', 'endColumn'] as const;
  const kept = movedLine(span, range[start], range[end]);
  return kept && { ...range, [start]: kept[0], [end]: kept[1] };
}

function movedRules<T extends RuleData>(span: Span, rules: T[] | undefined) {
  const next = (rules ?? []).flatMap(rule => {
    const ranges = rule.ranges.flatMap(range => movedRange(span, range) ?? []);
    return ranges.length ? [{ ...rule, ranges }] : [];
  });
  return next.length ? next : undefined;
}

function movedAnchor(span: Span, anchor: Anchor): Anchor {
  const kept = movedLine(span, anchor[span.axis], anchor[span.axis]);
  // A picture whose anchor cell is deleted stays where the cell was.
  return { ...anchor, [span.axis]: kept ? kept[0] : span.from };
}

/** A table loses its header row only together with the table. */
function movedTable(span: Span, table: TableData): TableData | [] {
  if (span.action === 'delete' && span.axis === 'row' && span.from <= table.range.startRow && span.to >= table.range.startRow) return [];
  const range = movedRange(span, table.range);
  if (!range) return [];
  if (span.axis === 'row') return { ...table, range };
  const width = range.endColumn - range.startColumn + 1;
  const columns = table.columns.filter((_column, index) => {
    const at = table.range.startColumn + index;
    return span.action === 'insert' || at < span.from || at > span.to;
  });
  if (span.action === 'insert' && span.from > table.range.startColumn && span.from <= table.range.endColumn) {
    const used = new Set(columns.map(column => column.displayName));
    let number = columns.length;
    const added = Array.from({ length: width - columns.length }, () => {
      do number++; while (used.has(`Column ${number}`));
      return { ...columns[0]!, id: newId(), displayName: `Column ${number}` };
    });
    columns.splice(span.from - table.range.startColumn, 0, ...added);
  }
  return { ...table, range, columns: columns.slice(0, width) };
}

/** Moves or removes add-on data when whole rows or columns are inserted or deleted outside the grid editor. */
export function shiftFeatures(grid: Grid, sheetId: string, span: Span) {
  if (!grid.resources?.length) return;
  const has = (kind: keyof typeof resourceNames) => readResource(grid, kind)[sheetId] !== undefined;
  if (has('filter')) updateSheetResource<FilterData>(grid, 'filter', sheetId, filter => {
    if (!filter) return undefined;
    if (span.action === 'delete' && span.axis === 'row' && span.from <= filter.ref.startRow && span.to >= filter.ref.startRow) return undefined;
    const ref = movedRange(span, filter.ref);
    // Hidden rows and column choices are positions, so a shifted filter starts again with everything shown.
    return ref ? { ...filter, ref, ...(span.axis === 'column' && { filterColumns: [] }), cachedFilteredOut: [] } : undefined;
  });
  if (has('conditional')) updateSheetResource<ConditionalRule[]>(grid, 'conditional', sheetId, rules => movedRules(span, rules));
  if (has('validation')) updateSheetResource<ValidationRule[]>(grid, 'validation', sheetId, rules => movedRules(span, rules));
  if (has('note')) updateSheetResource<Record<string, Record<string, NoteData>>>(grid, 'note', sheetId, notes =>
    notesByCell(Object.values(notes ?? {}).flatMap(row => Object.values(row)).flatMap(note => {
      const range = movedRange(span, cellRange(note.row, note.col));
      return range ? [{ ...note, row: range.startRow, col: range.startColumn }] : [];
    })));
  if (has('comment')) updateSheetResource<CommentData[]>(grid, 'comment', sheetId, comments => {
    const next = (comments ?? []).flatMap(comment => {
      const { row, column } = commentPoint(comment);
      const range = movedRange(span, cellRange(row, column));
      return range ? [{ ...comment, ref: rangeAddress(range) }] : [];
    });
    return next.length ? next : undefined;
  });
  if (has('table')) updateSheetResource<TableSheet>(grid, 'table', sheetId, current => {
    const tables = (current?.tables ?? []).flatMap(table => movedTable(span, table));
    return tables.length ? { tables, tableFilteredOutRows: [] } : undefined;
  });
  if (has('image')) updateSheetResource<DrawingSheet>(grid, 'image', sheetId, current => current && {
    ...current, data: Object.fromEntries(Object.entries(current.data ?? {}).map(([id, drawing]) => [id, drawing.sheetTransform
      ? { ...drawing, sheetTransform: { from: movedAnchor(span, drawing.sheetTransform.from), to: movedAnchor(span, drawing.sheetTransform.to) } }
      : drawing])),
  });
}

export function notesByCell(notes: NoteData[]) {
  if (!notes.length) return undefined;
  const cells: Record<string, Record<string, NoteData>> = {};
  for (const note of notes) (cells[note.row] ??= {})[note.col] = note;
  return cells;
}

export function dropSheetFeatures(grid: Grid, sheetId: string) {
  if (!grid.resources?.length) return;
  for (const kind of Object.keys(resourceNames) as (keyof typeof resourceNames)[]) {
    if (readResource(grid, kind)[sheetId] !== undefined) updateSheetResource(grid, kind, sheetId, () => undefined);
  }
}

export const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), byte => (byte % 36).toString(36)).join('');

/** The conditional formats XLSX can hold. */
const exportableConditions: ReadonlySet<string> = new Set(['highlightCell', 'colorScale', 'dataBar']);
const exportableImage = /^data:image\/(?:png|jpeg|gif);base64,/u;

export function canExportImage(image: DrawingData) {
  return typeof image.source === 'string' && exportableImage.test(image.source);
}

function sharesLinkedCell({ links }: SheetFeatures) {
  return new Set(links.map(link => `${link.row}:${link.column}`)).size !== links.length;
}

/** Each warning and the sheet content that causes it. */
const exportWarnings: readonly (readonly [string, (data: SheetFeatures) => boolean | undefined])[] = [
  ['The filter is exported without its chosen values, so every row shows.', data => Boolean(data.filter?.filterColumns?.length)],
  ['Icon-set conditional formats are not included.', data => data.conditional.some(rule => !exportableConditions.has(rule.rule.type))],
  ['Checkboxes are exported as TRUE/FALSE drop-down lists.', data => data.validation.some(rule => rule.type === 'checkbox')],
  ['Multiple-choice drop-downs are exported as single-choice lists.', data => data.validation.some(rule => rule.type === 'listMultiple')],
  ['Comment threads are exported as cell notes.', data => data.comments.length > 0],
  ['Pictures that are not embedded PNG, JPEG or GIF files are not included.', data => data.images.some(image => !canExportImage(image))],
  ['A cell with several links keeps only its first link.', sharesLinkedCell],
];

/** What an XLSX copy of this workbook changes or leaves out, in words for the person exporting it. */
export function xlsxExportWarnings(grid: string | undefined): string[] {
  const parsed = workbookGrid(grid);
  const found = new Set<string>();
  for (const id of parsed.sheetOrder ?? []) {
    const data = sheetFeatures(parsed, id);
    for (const [warning, applies] of exportWarnings) if (applies(data)) found.add(warning);
  }
  return [...found];
}
