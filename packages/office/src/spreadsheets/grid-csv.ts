import type { FWorksheet } from '@univerjs/sheets/facade';
import { csvBytes } from './csv-bytes.js';

type CsvSheet = Pick<FWorksheet, 'getSheet' | 'getRange' | 'getLastColumn' | 'getLastRow'>;

function visibleColumns(sheet: CsvSheet) {
  const model = sheet.getSheet();
  const columns: number[] = [];
  const last = sheet.getLastColumn();
  for (let index = 0; index <= last; index++) {
    if (model.getColVisible(index)) columns.push(index);
  }
  return columns;
}

function mergedFollower(model: ReturnType<CsvSheet['getSheet']>, row: number, column: number) {
  const merge = model.getMergedCell(row, column);
  return merge && (merge.startRow !== row || merge.startColumn !== column);
}

export function gridCsv(sheet: CsvSheet) {
  const columns = visibleColumns(sheet);
  const rows: string[][] = [];
  const model = sheet.getSheet();
  const last = sheet.getLastRow();
  const width = columns.at(-1);
  // An entirely hidden tab range has no display values to export.
  if (width === undefined) return new Uint8Array();
  for (let index = 0; index <= last; index++) {
    if (!model.getRowVisible(index)) continue;
    const [display = []] = sheet.getRange(index, 0, 1, width + 1).getDisplayValues();
    // The CSV leaves the covered cells blank, as they appear in the merged grid.
    rows.push(columns.map(column => mergedFollower(model, index, column) ? '' : display[column] ?? ''));
  }
  return csvBytes({ rows, escape: true });
}
