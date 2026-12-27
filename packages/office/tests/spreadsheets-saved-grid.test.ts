import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { convertSavedGrid } from '../src/spreadsheets.js';
import { exportXlsx } from '../src/spreadsheets/xlsx.js';
import { captureWorkbook } from '../src/spreadsheets/workbook.js';
import { xlsxExporter } from '@jini-ai/file-processor/write/xlsx';

const keys = { layout: 'acmeLayout', stylesOmitted: 'acmeStylesOmitted', origin: 'acmeOrigin' };

function saved(custom: object = { acmeLayout: true, acmeNote: 'kept' }) {
  return {
    name: 'Workbook', sheetOrder: ['sheet-0'],
    sheets: { 'sheet-0': {
      id: 'sheet-0', name: 'Budget', rowCount: 60, columnCount: 26, tabColor: '#ff0000',
      cellData: { 0: {
        0: { v: 'Rent', t: 1, s: 'd1', custom: { acmeOrigin: [0, 0], acmeTag: 'x' } },
        1: { v: 1200, s: { n: { pattern: '$#,##0.00' } } },
      } },
      columnData: { 0: { w: 120 } }, rowData: { 0: { h: 40 } },
      mergeData: [{ startRow: 1, startColumn: 0, endRow: 1, endColumn: 1 }],
    } },
    styles: { d1: { bl: 1 } },
    resources: [{ name: 'acme', data: '{"sheet":"sheet-0"}' }],
    custom,
  };
}

const convert = (value: unknown, original?: ExcelJS.Workbook) =>
  convertSavedGrid({ grid: JSON.stringify(value), keys }, { original });

async function originalFile() {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Budget');
  const cell = sheet.getCell('A1');
  cell.value = 'Rent';
  cell.style = { font: { bold: true, color: { theme: 4 } }, border: { bottom: { style: 'thin' } } };
  return new Uint8Array(await workbook.xlsx.writeBuffer());
}

async function exported(grid: string, original: Uint8Array, rename?: string) {
  const value = JSON.parse(grid);
  if (rename) value.sheets['sheet-0'].name = rename;
  const { worksheets } = captureWorkbook(JSON.stringify(value), 'xlsx');
  const bytes = await exportXlsx(worksheets, xlsxExporter.write, original, undefined, value);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(bytes.buffer as ArrayBuffer);
  return workbook.worksheets[0]!;
}

describe('saved grid conversion', () => {
  it('maps the host keys and keeps everything else', () => {
    const input = saved();
    const output = JSON.parse(convert(input));
    const cell = { ...input.sheets['sheet-0'].cellData[0][0], custom: { acmeTag: 'x', xlsx: [0, 0, 0] } };
    const expected = structuredClone(input) as Record<string, any>;
    expected.custom = { acmeNote: 'kept', xlsxLayout: 1, xlsxResidual: [{}] };
    expected.sheets['sheet-0'].cellData[0][0] = cell;
    expect(output).toEqual(expected);
  });

  it('maps the omitted-styles flag without claiming the layout', () => {
    const input = saved({ acmeStylesOmitted: true });
    delete (input.sheets['sheet-0'].cellData[0][0] as { custom?: object }).custom;
    expect(JSON.parse(convert(input)).custom).toEqual({ xlsxStylesOmitted: true });
  });

  it('removes a false flag and returns a Jini grid unchanged', () => {
    const once = convert(saved());
    expect(convertSavedGrid({ grid: once, keys })).toBe(once);
    const spaced = '{ "sheetOrder": [] }';
    expect(convertSavedGrid({ grid: spaced, keys })).toBe(spaced);
    const off = saved({ acmeLayout: false });
    delete (off.sheets['sheet-0'].cellData[0][0] as { custom?: object }).custom;
    expect(JSON.parse(convert(off)).custom).toEqual({});
  });

  it('accepts host keys spelled like Jini keys and stays idempotent', () => {
    const same = { layout: 'acmeLayout', stylesOmitted: 'xlsxStylesOmitted', origin: 'xlsx' };
    const input = saved({ xlsxStylesOmitted: true });
    (input.sheets['sheet-0'].cellData[0][0] as { custom: object }).custom = { xlsx: [0, 0] };
    const once = convertSavedGrid({ grid: JSON.stringify(input), keys: same });
    expect(JSON.parse(once).sheets['sheet-0'].cellData[0][0].custom).toEqual({ xlsx: [0, 0, 0] });
    expect(convertSavedGrid({ grid: once, keys: same })).toBe(once);
  });

  it.each([
    ['a text flag', { acmeLayout: 'yes' }, /"acmeLayout" value on the workbook\. Expected true or false/u],
    ['both flags', { acmeLayout: true, acmeStylesOmitted: true }, /only one of "acmeLayout" and "acmeStylesOmitted"/u],
    ['an existing style list', { acmeLayout: true, xlsxResidual: [] }, /"xlsxResidual" value on the workbook/u],
  ])('rejects %s', (_case, custom, message) => {
    expect(() => convert(saved(custom))).toThrow(expect.objectContaining({ code: 'invalid-data', message: expect.stringMatching(message) }));
  });

  it.each([[[0]], [[0, -1]], [['0', 0]], [[0, 16_384]], ['A1'], [null]])('rejects the origin %j, naming key, tab and cell', (origin) => {
    const input = saved();
    (input.sheets['sheet-0'].cellData[0][0] as { custom: object }).custom = { acmeOrigin: origin };
    expect(() => convert(input)).toThrow(/"acmeOrigin" value on tab "Budget", cell row 0, column 0\. Expected a zero-based/u);
  });

  it('rejects a cell that carries both origins', () => {
    const input = saved();
    (input.sheets['sheet-0'].cellData[0][0] as { custom: object }).custom = { acmeOrigin: [0, 0], xlsx: [0, 0, 0] };
    expect(() => convert(input)).toThrow(/"xlsx" value on tab "Budget"/u);
  });

  it('keeps file styles, merges and sizes in an export from the original file', async () => {
    const original = await originalFile();
    const sheet = await exported(convert(saved()), original);
    expect(sheet.getCell('A1').style).toMatchObject({ font: { bold: true, color: { theme: 4 } }, border: { bottom: { style: 'thin' } } });
    expect(sheet.getCell('B1').numFmt).toBe('$#,##0.00');
    expect(sheet.model.merges).toEqual(['A2:B2']);
    expect(sheet.getColumn(1).width).toBeCloseTo((120 - 5) / 7, 5);
    expect(sheet.getRow(1).height).toBe(30);
  });

  it('keeps file styles on a renamed tab when the original workbook is supplied', async () => {
    const original = await originalFile();
    const source = new ExcelJS.Workbook();
    await source.xlsx.load(original.slice().buffer);
    const grid = convert(saved(), source);
    expect(JSON.parse(grid).custom.xlsxResidual).toHaveLength(2);
    const sheet = await exported(grid, original, 'Costs');
    expect(sheet.name).toBe('Costs');
    expect(sheet.getCell('A1').style).toMatchObject({ font: { color: { theme: 4 } }, border: { bottom: { style: 'thin' } } });
  });

  it.each([[0, 0], [1, 2], [2, 2]])('converts legacy visibility %s to %s using the original worksheet', (hidden, expected) => {
    const original = new ExcelJS.Workbook();
    original.addWorksheet('Budget', { state: 'veryHidden' });
    const input = saved();
    Object.assign(input.sheets['sheet-0'], { name: 'Costs', hidden });
    const grid = convert(input, original);
    expect(JSON.parse(grid).sheets['sheet-0'].hidden).toBe(expected);
    expect(convertSavedGrid({ grid, keys }, { original })).toBe(grid);
  });

  it.each([
    ['veryHidden', undefined, 'veryHidden'],
    ['hidden', undefined, 'hidden'],
    ['veryHidden', 0, 'visible'],
    ['veryHidden', 1, 'hidden'],
  ] as const)('exports a %s source tab when the converted grid visibility is %s', async (state, hidden, expected) => {
    const source = new ExcelJS.Workbook();
    source.addWorksheet('Budget', { state }).getCell('A1').value = 'Rent';
    source.addWorksheet('Summary');
    const original = new Uint8Array(await source.xlsx.writeBuffer());
    const input = saved();
    input.sheetOrder.push('sheet-1');
    Object.assign(input.sheets, { 'sheet-1': { id: 'sheet-1', name: 'Summary', rowCount: 1, columnCount: 1 } });

    // An already converted legacy capture may have been saved without a template or visibility field.
    const converted = JSON.parse(convert(input));
    expect(converted.sheets['sheet-0']).not.toHaveProperty('hidden');
    if (hidden !== undefined) converted.sheets['sheet-0'].hidden = hidden;
    const sheet = await exported(JSON.stringify(converted), original, 'Costs');
    expect(sheet.name).toBe('Costs');
    expect(sheet.state).toBe(expected);
    expect(sheet.getCell('A1').value).toBe('Rent');
    expect(sheet.workbook.getWorksheet('Summary')?.state).toBe('visible');
  });

  it('keeps an explicit Hide on a grid that has already been converted', () => {
    const original = new ExcelJS.Workbook();
    original.addWorksheet('Budget', { state: 'veryHidden' });
    const ready = JSON.parse(convert(saved({ acmeStylesOmitted: true })));
    ready.sheets['sheet-0'].hidden = 1;
    const grid = JSON.stringify(ready);
    expect(convertSavedGrid({ grid, keys }, { original })).toBe(grid);
  });

  it('finds a tab renamed before conversion by its first-import id', async () => {
    const source = new ExcelJS.Workbook();
    await source.xlsx.load((await originalFile()).slice().buffer);
    const input = saved();
    input.sheets['sheet-0'].name = 'Costs';
    expect(JSON.parse(convert(input, source)).custom.xlsxResidual).toHaveLength(2);
  });
});
