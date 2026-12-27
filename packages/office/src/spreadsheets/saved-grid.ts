import type { ICellData, IWorkbookData, IWorksheetData } from '@univerjs/core';
import type { Style } from 'exceljs';
import { OfficeError } from '../core/errors.js';
import { checkCoordinates } from './limits.js';
import { workbookGrid } from './workbook.js';
import { remainingStyle } from './xlsx-style.js';

/** The custom property names a host's earlier adapter wrote into its saved grids. */
export interface SavedGridKeys {
  /** Workbook `custom` flag: the grid was seeded from a styled file and owns its layout. */
  layout: string;
  /** Workbook `custom` flag: the file's cell styles were left out of the grid. */
  stylesOmitted: string;
  /** Cell `custom` entry: the zero-based `[row, column]` where the source file styled the cell. */
  origin: string;
}

/** The parts of a loaded ExcelJS workbook the conversion reads. */
export interface OriginalWorkbook {
  readonly worksheets: ReadonlyArray<OriginalSheet>;
}
interface OriginalSheet {
  readonly name: string;
  readonly state?: 'visible' | 'hidden' | 'veryHidden';
  findCell(row: number, column: number): { readonly style: Partial<Style> } | undefined;
}

type Custom = Record<string, unknown>;
type Tab = Partial<IWorksheetData>;

function unexpected(key: string, where: string, expected: string): never {
  throw new OfficeError('invalid-data',
    `The saved grid has an unexpected "${key}" value ${where}. Expected ${expected}. Correct or remove that value, then convert again.`);
}

function isRecord(value: unknown): value is Custom {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** True when the workbook flag is set. The host key is removed, unless it already is Jini's. */
function takeFlag(custom: Custom, key: string) {
  if (!Object.hasOwn(custom, key)) return false;
  const value = custom[key];
  if (typeof value !== 'boolean') unexpected(key, 'on the workbook', 'true or false');
  // Deleting and re-adding Jini's own key would reorder an already converted grid.
  if (!(value && key === 'xlsxStylesOmitted')) delete custom[key];
  return value;
}

function isPosition(value: unknown): value is [number, number] {
  if (!Array.isArray(value) || value.length !== 2) return false;
  return value.every(index => Number.isSafeInteger(index) && index >= 0);
}

function readPosition(value: unknown, key: string, where: string): [number, number] {
  const expected = 'a zero-based [row, column] pair inside the sheet limits';
  if (!isPosition(value)) unexpected(key, where, expected);
  try {
    checkCoordinates(value[0], value[1]);
  } catch (error) {
    if (!(error instanceof OfficeError && error.code === 'invalid-range')) throw error;
    unexpected(key, where, expected);
  }
  return value;
}

/** A tab renamed since import is found by the `sheet-<index>` id its first import gave it. */
function originalSheet(original: OriginalWorkbook | undefined, id: string, tab: Tab) {
  const named = original?.worksheets.find(sheet => sheet.name === tab.name);
  if (named) return named;
  const index = /^sheet-(\d+)$/u.exec(id)?.[1];
  return index === undefined ? undefined : original?.worksheets[Number(index)];
}

/** Style properties the grid cannot show, shared between cells that have the same ones. */
function residualTable() {
  const entries: Array<Partial<Style>> = [{}];
  const ids = new Map([['{}', 0]]);
  return {
    entries,
    intern(style: Partial<Style>) {
      const key = JSON.stringify(style);
      let id = ids.get(key);
      if (id === undefined) {
        id = entries.push(style) - 1;
        ids.set(key, id);
      }
      return id;
    },
  };
}

type Conversion = { key: string; sheet: OriginalSheet | undefined; residual: ReturnType<typeof residualTable>; where: string };

/** Returns true when the cell carried the host's origin and now carries Jini's. */
function convertCell(cell: ICellData, { key, sheet, residual, where }: Conversion) {
  const custom: unknown = cell.custom;
  if (!isRecord(custom) || !Object.hasOwn(custom, key)) return false;
  const value = custom[key];
  // A host key spelled like Jini's own: three numbers mean the cell is already converted.
  if (key === 'xlsx' && Array.isArray(value) && value.length === 3) return false;
  const [row, column] = readPosition(value, key, where);
  const { [key]: _origin, ...rest } = custom;
  if (Object.hasOwn(rest, 'xlsx')) unexpected('xlsx', where, `only one of "xlsx" and "${key}"`);
  const style = sheet?.findCell(row + 1, column + 1)?.style;
  // An earlier adapter's grid holds no borders, so the file's own stay with the cell.
  cell.custom = { ...rest, xlsx: [row, column, residual.intern(style ? remainingStyle(style, false) : {})] };
  return true;
}

function convertTab(tab: Tab, conversion: Omit<Conversion, 'where'>) {
  let converted = false;
  for (const [row, cells] of Object.entries(tab.cellData ?? {})) {
    for (const [column, cell] of Object.entries(cells as Record<string, ICellData | null>)) {
      if (!cell) continue;
      const where = `on tab "${tab.name}", cell row ${row}, column ${column}`;
      converted = convertCell(cell, { ...conversion, where }) || converted;
    }
  }
  return converted;
}

function recoverVisibility(tab: Tab, sheet: OriginalSheet | undefined) {
  // Earlier adapters represented both XLSX hiding levels with the single flag 1.
  if (tab.hidden === 1 && sheet?.state === 'veryHidden') tab.hidden = 2;
}

function convertCells(grid: Partial<IWorkbookData>, key: string, original: OriginalWorkbook | undefined, legacyLayout: boolean) {
  const residual = residualTable();
  let converted = false;
  for (const [id, tab] of Object.entries(grid.sheets ?? {})) {
    const sheet = originalSheet(original, id, tab);
    const changed = convertTab(tab, { key, residual, sheet });
    // Recognized host metadata identifies a legacy grid, where the template can recover the missing state.
    if (legacyLayout || changed) recoverVisibility(tab, sheet);
    converted = changed || converted;
  }
  return converted ? residual.entries : undefined;
}

/** Returns true when the grid owns its layout. */
function convertFlags(custom: Custom, keys: SavedGridKeys) {
  const layout = takeFlag(custom, keys.layout);
  const omitted = takeFlag(custom, keys.stylesOmitted);
  if (layout && omitted) unexpected(keys.stylesOmitted, 'on the workbook', `only one of "${keys.layout}" and "${keys.stylesOmitted}"`);
  if (layout) custom.xlsxLayout = 1;
  if (omitted) custom.xlsxStylesOmitted = true;
  return layout;
}

function convertWorkbook(grid: Partial<IWorkbookData>, keys: SavedGridKeys, original: OriginalWorkbook | undefined) {
  const custom: Custom = { ...grid.custom };
  const legacyOmission = keys.stylesOmitted !== 'xlsxStylesOmitted' && custom[keys.stylesOmitted] === true;
  const layout = convertFlags(custom, keys);
  const residual = convertCells(grid, keys.origin, original, layout || legacyOmission) ?? (layout ? [{}] : undefined);
  if (residual) {
    if (Object.hasOwn(custom, 'xlsxResidual')) unexpected('xlsxResidual', 'on the workbook', 'no Jini style list in a grid that still has host keys');
    custom.xlsxResidual = residual;
  }
  if (grid.custom || Object.keys(custom).length) grid.custom = custom;
}

/**
 * Convert a grid saved by a host's earlier adapter into a Jini grid. A grid without the host's keys is
 * returned unchanged. Unknown properties, worksheet ids and resources are kept. Supply the loaded
 * original workbook to keep the styles the grid cannot show even if a tab is renamed later.
 */
export function convertSavedGrid(
  { grid, keys }: { grid: string; keys: SavedGridKeys }, { original }: { original?: OriginalWorkbook | undefined } = {},
): string {
  const parsed = workbookGrid(grid);
  const before = JSON.stringify(parsed);
  convertWorkbook(parsed, keys, original);
  const after = JSON.stringify(parsed);
  return after === before ? grid : after;
}
