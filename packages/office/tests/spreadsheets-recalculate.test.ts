import { expect, it } from 'vitest';
import { calculateWorkbook } from '../src/spreadsheets/calculate.js';
import type { SheetPatch, WorkbookContent } from '../src/spreadsheets/model.js';
import type { SheetCell, SheetValue } from '../src/spreadsheets/ports.js';
import { patchWorkbook } from '../src/spreadsheets/ranges.js';

const cell = (row: number, column: number, value: SheetValue, formula?: string): SheetCell => ({ row, column, value, ...(formula && { formula }) });

/** Results as another program saved them. The grid's engine knows neither ADDIN.PRICE nor the name `Rate`. */
function imported(): WorkbookContent {
  return { kind: 'Spreadsheet', charts: [], workbook: { format: 'xlsx', worksheets: [
    { name: 'Data', rows: 10, columns: 3, cells: [
      cell(0, 0, 1), cell(1, 0, 2), cell(2, 0, 0.1), cell(3, 0, 0.2),
      cell(0, 1, 10, '=A1*10'),
      cell(1, 1, 5, '=ADDIN.PRICE(A2)'),
      cell(2, 1, 50, '=B2*10'),
      cell(3, 1, 7, '=SUM(Rate)'),
      cell(4, 1, 0.3, '=A3+A4'),
      cell(5, 1, 12, '=SUM(B1,A2)'),
    ] },
    { name: 'Other tab', rows: 2, columns: 1, cells: [cell(0, 0, 8, "=ADDIN.PRICE(Data!A1)"), cell(1, 0, 4, '=Data!A2*2')] },
  ] } };
}

async function edited(...patches: SheetPatch[]) {
  let content = imported();
  for (const patch of patches) content = await patchWorkbook(content, patch, { calculate: calculateWorkbook });
  const values = (index: number) => Object.fromEntries(content.workbook.worksheets[index]!.cells
    .filter(({ formula }) => formula).map(({ formula, value }) => [formula, value]));
  return { data: values(0), other: values(1) };
}

const untouched = { '=ADDIN.PRICE(A2)': 5, '=B2*10': 50, '=SUM(Rate)': 7, '=A3+A4': 0.3 };

it('keeps the saved result of every formula an edit does not reach', async () => {
  const { data, other } = await edited({ op: 'sheet.set_range', range: 'C9', values: [['note']] });
  expect(data).toEqual({ ...untouched, '=A1*10': 10, '=SUM(B1,A2)': 12 });
  expect(other).toEqual({ '=ADDIN.PRICE(Data!A1)': 8, '=Data!A2*2': 4 });
});

it('updates what an edit reaches, through other formulas and tabs, and nothing else', async () => {
  const { data, other } = await edited({ op: 'sheet.set_range', range: 'A1', values: [[3]] });
  expect(data).toEqual({ ...untouched, '=A1*10': 30, '=SUM(B1,A2)': 32 });
  // The engine cannot work this out, and an old price would look like a current one.
  expect(other).toEqual({ '=ADDIN.PRICE(Data!A1)': '#NAME?', '=Data!A2*2': 4 });
});

it('marks every formula behind one the engine cannot work out', async () => {
  const { data } = await edited({ op: 'sheet.set_range', range: 'A2', values: [[4]] });
  expect(data).toMatchObject({ '=ADDIN.PRICE(A2)': '#NAME?', '=B2*10': '#NAME?', '=SUM(B1,A2)': 14, '=SUM(Rate)': 7 });
});

it('shows the engine\'s answer for a formula the edit wrote', async () => {
  const { data } = await edited({ op: 'sheet.set_range', range: 'C1:C2', values: [[{ formula: '=ADDIN.PRICE(A4)' }], [{ formula: '=A3+A4' }]] });
  expect(data['=ADDIN.PRICE(A4)']).toBe('#NAME?');
});

it('takes every result it can work out when asked to recalculate, and keeps the others', async () => {
  const { data } = await edited({ op: 'sheet.recalc' });
  expect(data).toMatchObject({ '=ADDIN.PRICE(A2)': 5, '=SUM(Rate)': 7, '=A3+A4': 0.1 + 0.2 });
});

it('fills in results the file never had, with whatever depends on them, and replaces saved errors', async () => {
  const content = imported();
  const [data, other] = content.workbook.worksheets;
  data!.cells = [cell(0, 0, 1), cell(0, 1, null, '=A1*10'), cell(1, 1, 0, '=B1+1'), cell(2, 1, '#REF!', '=Later!A1')];
  other!.cells = [];
  const next = await patchWorkbook(content, { op: 'sheet.add_sheet', name: 'Later' }, { calculate: calculateWorkbook });
  expect(next.workbook.worksheets[0]!.cells.map(({ value }) => value)).toEqual([1, 10, 11, 0]);
});
