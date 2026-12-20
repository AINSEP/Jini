import { LocaleType, Univer, UniverInstanceType, type IWorkbookData, type Workbook } from '@univerjs/core';
import { FUniver } from '@univerjs/core/facade';
import { UniverFormulaEnginePlugin } from '@univerjs/engine-formula';
import { UniverSheetsPlugin } from '@univerjs/sheets';
import { UniverSheetsFormulaPlugin } from '@univerjs/sheets-formula';
import '@univerjs/engine-formula/facade';
import '@univerjs/sheets/facade';
import '@univerjs/sheets-formula/facade';
import type { SheetDocument } from './ports.js';
import { idFor, initialWorkbook, readGridCell } from './workbook.js';

export async function calculateWorkbook(document: SheetDocument): Promise<SheetDocument> {
  if (!document.worksheets.some(({ cells }) => cells.some(({ formula }) => formula))) return document;
  const univer = new Univer({ locale: LocaleType.EN_US, locales: { [LocaleType.EN_US]: {} } });
  try {
    univer.registerPlugin(UniverFormulaEnginePlugin);
    univer.registerPlugin(UniverSheetsPlugin);
    univer.registerPlugin(UniverSheetsFormulaPlugin);
    const sheet = univer.createUnit<IWorkbookData, Workbook>(UniverInstanceType.UNIVER_SHEET, initialWorkbook({ name: 'Workbook', worksheets: document.worksheets }));
    const formula = FUniver.newAPI(univer).getFormula();
    const calculated = formula.onCalculationResultApplied(6_000);
    formula.executeCalculation();
    await calculated;
    return { ...document, worksheets: document.worksheets.map((tab, index) => ({
      ...tab, cells: tab.cells.map((original) => {
        if (!original.formula) return original;
        const { row, column } = original;
        const cell = sheet.getSheetBySheetId(idFor({ index }))?.getCellRaw(row, column);
        return cell ? { ...original, value: readGridCell({ row, column, cell }).value } : original;
      }),
    })) };
  } finally { univer.dispose(); }
}
