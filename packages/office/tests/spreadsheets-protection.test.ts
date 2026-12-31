import { expect, it, vi } from 'vitest';
import { createWorkbookPort, patchWorkbook, readRange, type SheetPatch, type WorkbookContent, type WorkbookRef, type WorkbookRow } from '../src/spreadsheets.js';
import { captureWorkbook } from '../src/spreadsheets/workbook.js';
import { createMemoryUnitOfWork } from '../src/testing.js';

function grid() {
  const range = { startRow: 0, endRow: 1, startColumn: 2, endColumn: 3 };
  return {
    sheetOrder: ['data', 'locked'],
    sheets: {
      data: { name: 'Data', rowCount: 60, columnCount: 26, cellData: { 0: { 2: { v: 17 } } } },
      locked: { name: 'Locked', rowCount: 60, columnCount: 26, cellData: {} },
    },
    resources: [
      { name: 'SHEET_WORKSHEET_PROTECTION_PLUGIN', data: JSON.stringify({ book: [{ subUnitId: 'locked' }] }) },
      { name: 'SHEET_RANGE_PROTECTION_PLUGIN', data: JSON.stringify({ data: [{ ranges: [range] }] }) },
    ],
  };
}

function workbook(): WorkbookContent {
  return { kind: 'Spreadsheet', charts: [], workbook: captureWorkbook(JSON.stringify(grid()), 'xlsx') };
}

it('commits distant writes but refuses protected cells and worksheets at the same revision', async () => {
  const store = createMemoryUnitOfWork<{ spreadsheets: WorkbookRow }>().store('spreadsheets');
  const port = createWorkbookPort(store);
  const ref = 'sheet' as WorkbookRef;
  await port.create({ ref, title: 'Book', workbook: workbook().workbook });
  await expect(port.edit({ ref, expectedRevision: 1, patch: { op: 'sheet.set_range', range: 'B1', values: [[4]] } }))
    .resolves.toMatchObject({ revision: 2 });
  for (const [sheet, range] of [['Data', 'C1'], ['Locked', 'A1']] as const) {
    await expect(port.edit({ ref, expectedRevision: 2, patch: { op: 'sheet.set_range', sheet, range, values: [[8]] } }))
      .rejects.toThrow('protected');
  }
  await expect(port.readRange({ ref, range: 'B1:C1' })).resolves.toMatchObject({ values: [[4, 17]] });
  await expect(port.open({ ref })).resolves.toMatchObject({ revision: 2 });
});

it('checks all edits before applying an in-place batch or passing it to calculation', async () => {
  const content = workbook();
  const calculate = vi.fn();
  const patch = { op: 'sheet.edit' as const, edits: [
    { sheet: 'Data', row: 1, column: 0, value: 4 }, { sheet: 'Data', row: 1, column: 2, value: 8 },
  ] };
  await expect(patchWorkbook(content, patch, { inPlace: true, calculate })).rejects.toThrow('protected');
  expect(calculate).not.toHaveBeenCalled();
  expect(content).toEqual(workbook());
});

it.each([
  { op: 'sheet.format', range: 'A1', rowHeight: 24 },
  { op: 'sheet.format', range: 'C10', columnWidth: 120 },
  { op: 'sheet.insert_rows', row: 1, position: 'above' },
  { op: 'sheet.delete_columns', columns: 'B:B' },
  { op: 'sheet.copy_range', range: 'C1', to: 'A9', move: true },
  { op: 'sheet.add_rule', range: 'C1', rule: { type: 'checkbox' } },
] satisfies SheetPatch[])('refuses $op with an affected protected cell or axis', async patch => {
  await expect(patchWorkbook(workbook(), patch)).rejects.toThrow('protected');
}, 15_000);

it('allows axis and validation changes outside the protected area', async () => {
  const format = await patchWorkbook(workbook(), { op: 'sheet.format', range: 'B1', columnWidth: 120 });
  const insert = await patchWorkbook(format, { op: 'sheet.insert_rows', row: 3, position: 'below' });
  const rule = await patchWorkbook(insert, { op: 'sheet.add_rule', range: 'A1', rule: { type: 'checkbox' } });
  expect(rule.workbook.grid).toContain('SHEET_DATA_VALIDATION_PLUGIN');
  expect(readRange(rule, 'Data', 'C1').values).toEqual([[17]]);
});

it('refuses a full grid save that drops existing protection', async () => {
  const updated = { ...grid(), resources: [] };
  await expect(patchWorkbook(workbook(), { op: 'sheet.capture', grid: JSON.stringify(updated) }))
    .rejects.toThrow('protected');
});

it('checks history restores against the current rules and allows unrelated undo and redo', async () => {
  const store = createMemoryUnitOfWork<{ spreadsheets: WorkbookRow }>().store('spreadsheets');
  const port = createWorkbookPort(store);
  const ref = 'sheet' as WorkbookRef;
  const unprotected = captureWorkbook(JSON.stringify({ ...grid(), resources: [] }), 'xlsx');
  await port.create({ ref, title: 'Book', workbook: unprotected });
  await port.edit({ ref, expectedRevision: 1, patch: { op: 'sheet.capture', grid: JSON.stringify(grid()) } });
  await expect(port.undo({ ref, expectedRevision: 2 })).rejects.toThrow('protected');
  await port.edit({ ref, expectedRevision: 2, patch: { op: 'sheet.set_range', range: 'A1', values: [[9]] } });
  await expect(port.undo({ ref, expectedRevision: 3 })).resolves.toMatchObject({ revision: 4 });
  await expect(port.readRange({ ref, range: 'A1' })).resolves.toMatchObject({ values: [[null]] });
  await expect(port.redo!({ ref, expectedRevision: 4 })).resolves.toMatchObject({ revision: 5 });
  await expect(port.readRange({ ref, range: 'A1' })).resolves.toMatchObject({ values: [[9]] });
});

it('allows a trusted native capture to change rules while enforcing the current protected cells', async () => {
  const store = createMemoryUnitOfWork<{ spreadsheets: WorkbookRow }>().store('spreadsheets');
  const port = createWorkbookPort(store);
  const ref = 'rules' as WorkbookRef;
  await port.create({ ref, title: 'Book', workbook: workbook().workbook });
  const next = { ...grid(), resources: [] };
  const save = () => ({ ref, expectedRevision: 1, patch: { op: 'sheet.capture' as const, grid: JSON.stringify(next) } });
  const options = { allowProtectionChanges: true };
  await expect(port.edit(save())).rejects.toThrow('protected');
  await expect(port.edit({ ...save(), suggestion: true }, options)).rejects.toThrow('protected');
  next.sheets.data.cellData[0][2].v = 42;
  await expect(port.edit(save(), options)).rejects.toThrow('protected');
  next.sheets.data.cellData[0][2].v = 17;
  await expect(port.edit(save(), options)).resolves.toMatchObject({ revision: 2 });
  await expect(port.edit({ ref, expectedRevision: 2, patch: { op: 'sheet.set_range', range: 'C1', values: [[8]] } }))
    .resolves.toMatchObject({ revision: 3 });
});

it('still validates the new rules and refuses headless protected edits with native save options', async () => {
  const options = { allowProtectionChanges: true };
  const next = grid();
  next.resources[1]!.data = 'invalid';
  await expect(patchWorkbook(workbook(), { op: 'sheet.capture', grid: JSON.stringify(next) }, options))
    .rejects.toMatchObject({ code: 'bad-format' });
  await expect(patchWorkbook(workbook(), { op: 'sheet.set_range', range: 'C1', values: [[99]] }, options))
    .rejects.toThrow('protected');
});
