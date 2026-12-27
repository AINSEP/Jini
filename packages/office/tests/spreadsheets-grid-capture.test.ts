import { LocaleType, Univer, UniverInstanceType } from '@univerjs/core';
import { FUniver } from '@univerjs/core/facade';
import { UniverSheetsPlugin } from '@univerjs/sheets';
import '@univerjs/sheets/facade';
import { expect, it } from 'vitest';
import { gridCsv } from '../src/spreadsheets/grid-csv.js';
import { compactGridStyles } from '../src/spreadsheets/grid-styles.js';
import { restoreWorkbook, workbookGrid } from '../src/spreadsheets/workbook.js';

it('interns styles shared by cells, rows, and workbook defaults', () => {
  const grid = workbookGrid(JSON.stringify({
    styles: { original: { bl: 1, fs: 15 }, alias: { fs: 15, bl: 1 } },
    defaultStyle: 'alias',
    sheets: { tab: {
      cellData: { 0: { 0: { v: 'first', s: { fs: 15, bl: 1 } }, 1: { s: 'alias' } } },
      rowData: { 0: { s: 'alias' } },
    } },
  }));
  expect(compactGridStyles(grid)).toEqual({
    styles: { original: { bl: 1, fs: 15 } },
    defaultStyle: 'original',
    sheets: { tab: {
      cellData: { 0: { 0: { v: 'first', s: 'original' }, 1: { s: 'original' } } },
      rowData: { 0: { s: 'original' } },
    } },
  });
});

it('restores unsaved cells, tab names, and import flags from a retained capture', () => {
  const saved = { format: 'xlsx' as const, worksheets: [{ name: 'Saved', rows: 1, columns: 1,
    cells: [{ row: 0, column: 0, value: 'saved value' }] }] };
  const kept = JSON.stringify({
    id: 'old-unit', sheetOrder: ['new-tab'], custom: { xlsxStylesOmitted: true },
    sheets: { 'new-tab': { name: 'Renamed', cellData: { 0: { 0: { v: 'unsaved value' } } } } },
  });
  expect(restoreWorkbook(saved, 'File', kept)).toEqual({
    name: 'File', sheetOrder: ['new-tab'], custom: { xlsxStylesOmitted: true },
    sheets: { 'new-tab': { name: 'Renamed', cellData: { 0: { 0: { v: 'unsaved value' } } } } },
  });
});

it('exports display text with hidden rows, hidden columns and merged followers left out', () => {
  const univer = new Univer({ locale: LocaleType.EN_US, locales: { [LocaleType.EN_US]: {} } });
  try {
    univer.registerPlugin(UniverSheetsPlugin);
    univer.createUnit(UniverInstanceType.UNIVER_SHEET, workbookGrid(JSON.stringify({
      id: 'book', sheetOrder: ['tab'], sheets: { tab: {
        id: 'tab', name: 'Data', rowCount: 10, columnCount: 10,
        rowData: { 1: { hd: 1 } }, columnData: { 1: { hd: 1 } },
        mergeData: [{ startRow: 0, startColumn: 2, endRow: 0, endColumn: 3 }],
        cellData: {
          0: { 0: { v: '=1', t: 1 }, 1: { v: 'hidden column' }, 2: { v: 'merged' }, 3: { v: 'covered' } },
          1: { 0: { v: 'hidden row' } },
          2: { 0: { v: 1, t: 3 }, 2: { v: 'quoted, value' }, 3: { v: ' +2', t: 1 } },
        },
      } },
    })));
    const worksheet = FUniver.newAPI(univer).getActiveWorkbook()!.getActiveSheet();
    worksheet.getSheet().getCellMatrix().setValue(0, 2, { v: 'updated' });
    expect(new TextDecoder().decode(gridCsv(worksheet))).toBe("'=1,updated,\nTRUE,\"quoted, value\",' +2\n");
  } finally {
    univer.dispose();
  }
});
