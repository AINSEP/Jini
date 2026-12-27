import { ICommandService, LocaleType, Univer, UniverInstanceType, type IWorkbookData, type Workbook } from '@univerjs/core';
import { UniverFormulaEnginePlugin } from '@univerjs/engine-formula';
import { AutoFillCommand, MoveRangeCommand, SetBorderBasicCommand, UniverSheetsPlugin } from '@univerjs/sheets';
import { UniverSheetsFormulaPlugin } from '@univerjs/sheets-formula';
import '@univerjs/engine-formula/facade';
import '@univerjs/sheets/facade';
import '@univerjs/sheets-formula/facade';
import { OfficeError } from '../core/errors.js';

/**
 * Runs the grid engine's own commands on a saved grid, without a page. Only the editor's data plugins are
 * missing here, so their resources are not read back: the caller keeps them.
 */

type Area = { startRow: number; startColumn: number; endRow: number; endColumn: number };

export type GridCommand =
  | { kind: 'border'; sheetId: string; area: Area; sides: string; style: number; color: string }
  | { kind: 'move'; sheetId: string; toSheetId: string; from: Area; to: Area }
  | { kind: 'fill'; sheetId: string; source: Area; target: Area };

const unitId = 'workbook';

function engineCommand(command: GridCommand): { id: string; params: object } {
  const shared = { unitId, subUnitId: command.sheetId };
  if (command.kind === 'border') return { id: SetBorderBasicCommand.id, params: { ...shared, ranges: [command.area],
    value: { type: command.sides, style: command.style, color: command.color } } };
  if (command.kind === 'fill') return { id: AutoFillCommand.id, params: { ...shared, sourceRange: command.source, targetRange: command.target } };
  return { id: MoveRangeCommand.id, params: { fromUnitId: unitId, fromSubUnitId: command.sheetId, toUnitId: unitId,
    toSubUnitId: command.toSheetId, fromRange: command.from, toRange: command.to } };
}

/** The grid with the command applied: its tabs, cell styles and tab order. Everything else is left as it was. */
export async function runGridCommand(grid: Partial<IWorkbookData>, command: GridCommand): Promise<Partial<IWorkbookData>> {
  const univer = new Univer({ locale: LocaleType.EN_US, locales: { [LocaleType.EN_US]: {} } });
  try {
    univer.registerPlugin(UniverFormulaEnginePlugin);
    univer.registerPlugin(UniverSheetsPlugin);
    univer.registerPlugin(UniverSheetsFormulaPlugin);
    const { resources: _resources, ...cells } = structuredClone(grid);
    const workbook = univer.createUnit<IWorkbookData, Workbook>(UniverInstanceType.UNIVER_SHEET, { ...cells, id: unitId } as IWorkbookData);
    const { id, params } = engineCommand(command);
    if (!await univer.__getInjector().get(ICommandService).executeCommand(id, params)) {
      throw new OfficeError('invalid-range', 'The spreadsheet refused this change. Unmerge the cells in both ranges and retry.');
    }
    const saved = structuredClone(workbook.save());
    return { ...grid, sheets: saved.sheets, styles: saved.styles, sheetOrder: saved.sheetOrder };
  } finally {
    univer.dispose();
  }
}
