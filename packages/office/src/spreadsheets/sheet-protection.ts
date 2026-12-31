import type { IWorkbookData } from '@univerjs/core';
import { z } from 'zod';
import { OfficeError } from '../core/errors.js';
import { deletedSpan } from './delete-span.js';
import { insertSpan } from './feature-patches.js';
import { cellRange, commentPoint, intersects, sheetFeatures, type FeatureRange } from './features.js';
import { tabChanges } from './grid-diff.js';
import { sheetLimits } from './limits.js';
import type { SheetGridSpan, SheetPatch, WorkbookContent } from './model.js';
import { restoreWorkbook, workbookGrid } from './workbook.js';

type Grid = Partial<IWorkbookData>;
type Protection = Map<string, { sheet: boolean; ranges: FeatureRange[] }>;
type Span = Pick<SheetGridSpan, 'sheet' | 'axis' | 'from'>;

const worksheetRules = 'SHEET_WORKSHEET_PROTECTION_PLUGIN';
const rangeRules = 'SHEET_RANGE_PROTECTION_PLUGIN';
const byWorksheet = z.record(z.string(), z.array(z.object({ subUnitId: z.string() })));
const index = z.number().int();
const gridRange = z.object({ startRow: index, endRow: index, startColumn: index, endColumn: index, rangeType: index.optional() });
const byRange = z.record(z.string(), z.array(z.object({ ranges: z.array(gridRange) })));

function readProtection<T extends z.ZodType>(data: string, schema: T): z.output<T> {
  try {
    return schema.parse(JSON.parse(data));
  } catch (cause) {
    throw new OfficeError('bad-format', 'Saved spreadsheet protection could not be read.', { cause });
  }
}

function protectedArea({ rangeType, ...area }: z.output<typeof gridRange>): FeatureRange {
  // Whole rows and columns carry a range type and may use sentinel values on the other axis.
  if (rangeType === 1) return { ...area, startColumn: 0, endColumn: sheetLimits.columns - 1 };
  if (rangeType === 2) return { ...area, startRow: 0, endRow: sheetLimits.rows - 1 };
  if (rangeType === 3) return { startRow: 0, endRow: sheetLimits.rows - 1, startColumn: 0, endColumn: sheetLimits.columns - 1 };
  return area;
}

function addRanges(protection: Protection, data: string) {
  for (const [id, rules] of Object.entries(readProtection(data, byRange))) {
    const entry = protection.get(id) ?? { sheet: false, ranges: [] };
    for (const { ranges } of rules) entry.ranges.push(...ranges.map(protectedArea));
    // Some snapshots serialize empty rule lists for unprotected sheets.
    if (entry.ranges.length) protection.set(id, entry);
  }
}

function addWorksheets(protection: Protection, data: string) {
  for (const { subUnitId } of Object.values(readProtection(data, byWorksheet)).flat()) {
    const previous = protection.get(subUnitId);
    protection.set(subUnitId, { sheet: true, ranges: previous?.ranges ?? [] });
  }
}

function protectionFor(grid: Grid): Protection {
  const protection: Protection = new Map();
  for (const { name, data } of grid.resources ?? []) {
    // An empty serialized resource represents a workbook with no rules of that kind.
    if (!data) continue;
    if (name === worksheetRules) addWorksheets(protection, data);
    if (name === rangeRules) addRanges(protection, data);
  }
  return protection;
}

export function savedSheetProtection(grid: string | undefined) {
  return protectionFor(workbookGrid(grid));
}

function unavailable(sheet: string): never {
  throw new OfficeError('invalid-range', `The change touches protected cells, rows, columns or tab settings on "${sheet}".`);
}

function spansFor(patch: SheetPatch, first: string): Span[] {
  switch (patch.op) {
    case 'sheet.grid':
    case 'sheet.capture': return patch.spans ?? [];
    case 'sheet.insert_rows':
    case 'sheet.insert_columns': return [insertSpan(patch, patch.sheet ?? first)];
    case 'sheet.delete_rows':
    case 'sheet.delete_columns': return [{ sheet: patch.sheet ?? first, ...deletedSpan(patch) }];
    default: return [];
  }
}

const axisEnds = { row: 'endRow', column: 'endColumn' } as const;
const axisStarts = { row: 'startRow', column: 'startColumn' } as const;

function affectsAxis(ranges: FeatureRange[], axis: Span['axis'], from: number, to: number) {
  return ranges.some(range => from <= range[axisEnds[axis]] && to >= range[axisStarts[axis]]);
}

function affectsCells(change: ReturnType<typeof tabChanges>, ranges: FeatureRange[]) {
  if (!change) return false;
  const hit = (area: FeatureRange) => ranges.some(range => intersects(range, area));
  return change.cells.some(({ row, column }) => hit(cellRange(row, column)))
    || change.axes.some(({ axis, index }) => affectsAxis(ranges, axis, index, index))
    || (change.merges?.add ?? []).some(hit)
    || (change.merges?.remove ?? []).some(hit);
}

function protectedFeatures(grid: Grid, id: string, ranges: FeatureRange[]) {
  const { filter, conditional, validation, notes, comments, tables, images } = sheetFeatures(grid, id);
  const hit = (area: FeatureRange) => ranges.some(range => intersects(range, area));
  const at = ({ row, column }: { row: number; column: number }) => hit(cellRange(row, column));
  return {
    filter: filter && hit(filter.ref) ? filter : undefined,
    conditional: conditional.filter(rule => rule.ranges.some(hit)),
    validation: validation.filter(rule => rule.ranges.some(hit)),
    notes: notes.filter(({ row, col }) => at({ row, column: col })),
    comments: comments.filter(note => at(commentPoint(note))),
    tables: tables.filter(table => hit(table.range)),
    images: images.filter(({ sheetTransform }) => at(sheetTransform?.from ?? { row: 0, column: 0 })),
  };
}

const different = (left: unknown, right: unknown) => JSON.stringify(left) !== JSON.stringify(right);

function chartsOn({ charts, workbook }: WorkbookContent, name: string) {
  const first = workbook.worksheets[0]?.name;
  return charts.filter(chart => (chart.sheet ?? first) === name).map(chart => ({ ...chart, sheet: name }));
}

function movesWorksheet({ patch, before }: ProtectionCheck, name: string) {
  return patch?.op === 'sheet.manage_sheet' && patch.action === 'move' && (patch.sheet ?? before.workbook.worksheets[0]?.name) === name;
}

function protectsWholeTab(input: ProtectionCheck, grids: { old: Grid; next: Grid }, id: string) {
  const { before, after } = input;
  const previous = grids.old.sheets?.[id];
  const current = grids.next.sheets?.[id];
  const name = previous?.name ?? '';
  // Only a command moving this tab counts as changing its order.
  return movesWorksheet(input, name) || different(previous, current)
    || different(sheetFeatures(grids.old, id), sheetFeatures(grids.next, id))
    || different(chartsOn(before, name), chartsOn(after, name));
}

type ProtectionCheck = { before: WorkbookContent; after: WorkbookContent; patch?: SheetPatch; allowProtectionChanges?: boolean | undefined; protection: Protection };

function tabLabel(grid: Grid, id: string) {
  return grid.sheets?.[id]?.name ?? id;
}

function checkSavedRules(before: Protection, next: Grid, old: Grid) {
  const after = protectionFor(next);
  for (const [id, entry] of before) {
    // A write cannot relax the rules that applied when it started.
    if (different(entry, after.get(id))) unavailable(tabLabel(old, id));
  }
}

function shiftsProtectedAxis(spans: Span[], ranges: FeatureRange[], oldName: string, newName?: string) {
  // A structural edit also moves the cells beyond its starting coordinate.
  return spans.some(span => (span.sheet === oldName || span.sheet === newName) && affectsAxis(ranges, span.axis, span.from, Infinity));
}

function checkProtectedTab(spans: Span[], grids: { old: Grid; next: Grid }, id: string, ranges: FeatureRange[]) {
  const previous = grids.old.sheets?.[id];
  const current = grids.next.sheets?.[id];
  // Missing tabs cannot retain the cells their rule covers.
  if (!previous || !current) unavailable(tabLabel(grids.old, id));
  const name = tabLabel(grids.old, id);
  if (shiftsProtectedAxis(spans, ranges, name, current.name) || affectsCells(tabChanges(previous, current, grids.old, grids.next), ranges)
    || different(protectedFeatures(grids.old, id, ranges), protectedFeatures(grids.next, id, ranges))) unavailable(name);
}

/** Compare staged writes to the saved rules. A headless command has no editor collaborator grant. */
export function enforceSheetProtection(input: ProtectionCheck) {
  const { before, after, protection } = input;
  const old = restoreWorkbook(before.workbook, 'Workbook');
  const next = restoreWorkbook(after.workbook, 'Workbook');
  // Whole captures can otherwise remove the rules along with the changed cells.
  if (input.patch?.op === 'sheet.capture' && input.allowProtectionChanges === true) protectionFor(next);
  else checkSavedRules(protection, next, old);
  // History restores compare stored results and don't carry forward command spans.
  const spans = input.patch ? spansFor(input.patch, before.workbook.worksheets[0]!.name) : [];
  for (const [id, { sheet, ranges }] of protection) {
    // Worksheet protection covers the entire tab, including sheet-level changes.
    if (sheet && protectsWholeTab(input, { old, next }, id)) unavailable(tabLabel(old, id));
    if (ranges.length) checkProtectedTab(spans, { old, next }, id, ranges);
  }
}

export function checkHistoryProtection(before: WorkbookContent, after: WorkbookContent) {
  const protection = savedSheetProtection(before.workbook.grid);
  // History can restore a revision from before the current rules were added.
  if (protection.size) enforceSheetProtection({ before, after, protection });
}
