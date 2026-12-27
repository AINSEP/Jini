import { expect, it } from 'vitest';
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
