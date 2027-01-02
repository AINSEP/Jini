import { readXlsx } from '@jini-ai/file-processor/read/xlsx';
import { xlsxExporter } from '@jini-ai/file-processor/write/xlsx';
import { detectCsvDelimiter } from '@jini-ai/file-processor/csv-dialect';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { createNodeSheetCodec, encodeWorkbook } from '../src/spreadsheets/node.js';
import { captureWorkbook, restoreWorkbook, workbookGrid } from '../src/spreadsheets/workbook.js';

const processor = { readXlsx, writeXlsx: xlsxExporter.write, detectCsvDelimiter };
const codec = createNodeSheetCodec(processor);

async function template() {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('Data');
  sheet.getCell('A1').value = 42;
  sheet.getCell('A1').style = {
    font: { bold: true, italic: true, underline: true, strike: true, color: { argb: 'FF123456' }, name: 'Arial', size: 14 },
    alignment: { horizontal: 'justify', vertical: 'middle', wrapText: true, indent: 1 },
    fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF999999' } },
    border: { bottom: { style: 'thin' } }, numFmt: '0.00',
  };
  sheet.getCell('C1').value = 'Neighbor';
  sheet.getCell('C1').style = sheet.getCell('A1').style;
  sheet.mergeCells('A2:B2');
  sheet.getRow(2).height = 24;
  sheet.getRow(2).hidden = true;
  sheet.getColumn(2).width = 20;
  sheet.getColumn(2).hidden = true;
  return new Uint8Array(await book.xlsx.writeBuffer());
}

async function load(bytes: Uint8Array, maxGridBytes?: number) {
  return codec.importWorkbook!({ bytes, name: 'Data', ...(maxGridBytes === undefined ? {} : { maxGridBytes }) });
}

function tab(grid: ReturnType<typeof workbookGrid>) {
  return grid.sheets!['sheet-0']!;
}

async function save(grid: string, original?: Uint8Array) {
  const { bytes } = await encodeWorkbook(processor)({
    format: 'xlsx', original,
    content: { kind: 'Spreadsheet', charts: [], workbook: captureWorkbook(grid, 'xlsx') },
  });
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(new Uint8Array(bytes).buffer);
  return book.getWorksheet('Data')!;
}

it('round-trips workbook layout and shares equivalent cell styles', async () => {
  const original = await template();
  const { grid } = await load(original);
  const parsed = workbookGrid(grid);
  expect(parsed.custom?.xlsxLayout).toBe(1);
  expect(tab(parsed)).toMatchObject({
    rowData: { 1: { h: 32, hd: 1 } }, columnData: { 1: { w: 145, hd: 1 } },
    mergeData: [{ startRow: 1, endRow: 1, startColumn: 0, endColumn: 1 }],
  });
  expect(tab(parsed).cellData?.[0]?.[0]?.s).toBe(tab(parsed).cellData?.[0]?.[2]?.s);
  const sheet = await save(grid!, original);
  expect(sheet.getCell('A1')).toMatchObject({
    value: 42,
    style: {
      font: { bold: true, italic: true, underline: true, strike: true, color: { argb: 'FF123456' }, name: 'Arial', size: 14 },
      alignment: { horizontal: 'justify', vertical: 'middle', wrapText: true, indent: 1 },
      fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF999999' } },
      border: { bottom: { style: 'thin' } }, numFmt: '0.00',
    },
  });
  expect(sheet.getCell('B2').master.address).toBe('A2');
  expect(sheet.getRow(2)).toMatchObject({ height: 24, hidden: true });
  expect(sheet.getColumn(2)).toMatchObject({ width: 20, hidden: true });
});

const longHeader = 'Quarterly operating expenses';

/** ExcelJS always writes a width for a hidden column. Other writers leave it out. */
async function withoutColumnWidths(bytes: Uint8Array) {
  const zip = await JSZip.loadAsync(bytes);
  const path = 'xl/worksheets/sheet1.xml';
  const xml = await zip.file(path)!.async('string');
  zip.file(path, xml.replace(/(<col [^>]*?) width="[^"]*"/gu, '$1'));
  return zip.generateAsync({ type: 'uint8array' });
}

async function valuesOnly(change?: (sheet: ExcelJS.Worksheet) => void, finish = async (bytes: Uint8Array) => bytes) {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('Data');
  sheet.addRow([longHeader, 'Id', 'x'.repeat(500)]);
  sheet.addRow([1, 2, 3]);
  change?.(sheet);
  const { grid } = await load(await finish(new Uint8Array(await book.xlsx.writeBuffer())));
  return tab(workbookGrid(grid)).columnData;
}

it('sizes the columns of an XLSX that carries no widths from its header and values', async () => {
  // The default width holds a short column, and a very long value stops at the limit.
  expect(await valuesOnly()).toEqual({ 0: { w: 16 + 8 * longHeader.length }, 2: { w: 400 } });
  expect(await valuesOnly(sheet => { sheet.getColumn(1).hidden = true; }, withoutColumnWidths))
    .toEqual({ 0: { w: 16 + 8 * longHeader.length, hd: 1 }, 2: { w: 400 } });
});

it('keeps the widths an XLSX carries, and adds none beside them', async () => {
  expect(await valuesOnly(sheet => { sheet.getColumn(2).width = 20; })).toEqual({ 1: { w: 145 } });
  expect(await valuesOnly(sheet => { sheet.properties.defaultColWidth = 30; })).toEqual({});
});

it('clears grid formatting and borders on one cell without clearing a shared neighbor style', async () => {
  const original = await template();
  const parsed = workbookGrid((await load(original)).grid);
  tab(parsed).cellData![0]![0]!.s = null;
  const sheet = await save(JSON.stringify(parsed), original);
  expect(sheet.getCell('A1').font?.bold).toBeUndefined();
  expect(sheet.getCell('A1').border?.bottom).toBeUndefined();
  expect(sheet.getCell('C1').font.bold).toBe(true);
  expect(sheet.getCell('C1').border.bottom?.style).toBe('thin');
});

it('keeps the file border for a grid imported before the grid drew borders', async () => {
  const original = await template();
  const parsed = workbookGrid((await load(original)).grid);
  delete parsed.custom!.xlsxBorders;
  tab(parsed).cellData![0]![0]!.s = null;
  const sheet = await save(JSON.stringify(parsed), original);
  expect(sheet.getCell('A1').font?.bold).toBeUndefined();
  expect(sheet.getCell('A1').border.bottom?.style).toBe('thin');
});

it('keeps the border with a cell moved by a row insert and in a copy of the captured grid', async () => {
  const original = await template();
  const parsed = workbookGrid((await load(original)).grid);
  const data = tab(parsed).cellData!;
  data[1] = data[0]!;
  delete data[0];
  tab(parsed).mergeData = [{ startRow: 2, endRow: 2, startColumn: 0, endColumn: 1 }];
  for (const source of [original, undefined]) {
    const sheet = await save(JSON.stringify(parsed), source);
    expect(sheet.getCell('A1').border?.bottom).toBeUndefined();
    expect(sheet.getCell('A2')).toMatchObject({ value: 42, border: { bottom: { style: 'thin' } } });
  }
});

it('falls back to sizes and merges before exceeding the styled grid byte budget', async () => {
  const original = await template();
  const full = await load(original);
  const fallback = await load(original, Buffer.byteLength(full.grid!) - 1);
  const parsed = workbookGrid(fallback.grid);
  expect(parsed.custom?.xlsxLayout).toBeUndefined();
  expect(parsed.custom?.xlsxStylesOmitted).toBe(true);
  expect(workbookGrid(full.grid).custom?.xlsxStylesOmitted).toBeUndefined();
  expect(tab(parsed).mergeData).toHaveLength(1);
  expect(tab(parsed).rowData?.[1]?.hd).toBe(1);
  expect(tab(parsed).cellData?.[0]?.[0]?.s).toBeUndefined();
  expect((await save(fallback.grid!, original)).getCell('A1').font.bold).toBe(true);
  await expect(load(original, 1)).resolves.toEqual({
    format: 'xlsx', worksheets: full.worksheets, xlsxStylesOmitted: true,
  });
});

it('opens values and exports original layout when even the basic layout is over budget', async () => {
  const original = await template();
  const workbook = await load(original, 1);
  expect(workbook.grid).toBeUndefined();
  expect(workbook.xlsxStylesOmitted).toBe(true);
  expect(workbook.worksheets[0]?.cells).toContainEqual(expect.objectContaining({ value: 42 }));
  const { bytes } = await encodeWorkbook(processor)({
    format: 'xlsx', original, content: { kind: 'Spreadsheet', charts: [], workbook },
  });
  expect(bytes).toEqual(original);
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(new Uint8Array(bytes).buffer);
  const sheet = book.getWorksheet('Data')!;
  expect(sheet.getCell('A1')).toMatchObject({ value: 42, font: { color: { argb: 'FF123456' } } });
  expect(sheet.getCell('B2').master.address).toBe('A2');
  expect(sheet.getColumn(2)).toMatchObject({ width: 20, hidden: true });
});

it('keeps template styles and widths when exporting a changed value after a values-only import', async () => {
  const original = await template();
  const workbook = await load(original, 1);
  workbook.worksheets[0]!.cells[0]!.value = 52;
  const { bytes } = await encodeWorkbook(processor)({
    format: 'xlsx', original, content: { kind: 'Spreadsheet', charts: [], workbook },
  });
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(new Uint8Array(bytes).buffer);
  const sheet = book.getWorksheet('Data')!;
  expect(sheet.getCell('A1')).toMatchObject({ value: 52, font: { color: { argb: 'FF123456' } } });
  expect(sheet.getCell('B2').master.address).toBe('A2');
  expect(sheet.getColumn(2)).toMatchObject({ width: 20, hidden: true });
});

it.each([
  ['rgb(18, 52, 86)', 'FF123456'],
  ['rgba(18, 52, 86, 0.5)', '80123456'],
  ['rgb(18 52 86 / 50%)', '80123456'],
  ['123456', 'FF123456'],
  ['12345680', '80123456'],
  ['1a4', 'FF11AA44'],
  ['1a48', '8811AA44'],
])('exports the grid color %s as %s', async (rgb, argb) => {
  const original = await template();
  const grid = workbookGrid((await load(original)).grid);
  tab(grid).cellData![0]![0]!.s = { cl: { rgb }, bg: { rgb } };
  const sheet = await save(JSON.stringify(grid), original);
  expect(sheet.getCell('A1').font.color).toEqual({ argb });
  expect(sheet.getCell('A1').fill).toMatchObject({ fgColor: { argb } });
});

it('checks file, archive and worksheet budgets on open and import', async () => {
  const bytes = await template();
  for (const [limits, message] of [
    [{ fileBytes: bytes.length - 1 }, /file size in bytes/u],
    [{ zipEntries: 1 }, /files inside the XLSX workbook/u],
    [{ expandedZipBytes: 10 }, /expanded XLSX size/u],
    [{ tabs: 0 }, /worksheet tabs/u],
  ] as const) {
    await expect(codec.open({ format: 'xlsx', bytes, limits })).rejects.toMatchObject({ code: 'invalid-range', message: expect.stringMatching(message) });
    await expect(codec.importWorkbook!({ bytes, name: 'Data', limits })).rejects.toMatchObject({ code: 'invalid-range', message: expect.stringMatching(message) });
  }
  await expect(codec.open({ format: 'xlsx', bytes, limits: { fileBytes: bytes.length, tabs: 1 } })).resolves.toHaveLength(1);
});

it('checks charts and their data rows on XLSX open, import, and copy save', async () => {
  const workbook = { format: 'xlsx' as const, worksheets: [{ name: 'Data', rows: 3, columns: 2,
    cells: [{ row: 0, column: 0, value: 'one' }, { row: 0, column: 1, value: 1 },
      { row: 1, column: 1, value: 2 }, { row: 2, column: 1, value: 3 }] }] };
  const format = 'xlsx' as const;
  const { bytes } = await encodeWorkbook(processor)({ format, content: {
    kind: 'Spreadsheet', workbook, charts: [{ style: 'line', range: 'A1:B3', title: 'Series' }],
  } });
  await expect(codec.open({ format, bytes, limits: { charts: 0 } })).rejects.toThrow(/charts per workbook/u);
  await expect(codec.importWorkbook!({ bytes, name: 'Chart', limits: { chartRows: 2 } })).rejects.toThrow(/rows per chart/u);
  await expect(codec.save({ format, bytes, edits: [], limits: { charts: 0 } })).rejects.toThrow(/charts per workbook/u);
  await expect(codec.open({ format, bytes, limits: { charts: 1, chartRows: 3 } })).resolves.toHaveLength(1);
});

it.each([false, true])('keeps very hidden tabs in the grid and XLSX export with a template: %s', async withTemplate => {
  const book = new ExcelJS.Workbook();
  book.addWorksheet('Data', { state: 'veryHidden' }).getCell('A1').value = 42;
  book.addWorksheet('Ordinary hidden', { state: 'hidden' });
  book.addWorksheet('Visible');
  const original = new Uint8Array(await book.xlsx.writeBuffer());
  const converted = await load(original);
  const restored = restoreWorkbook(converted, 'Workbook');
  expect(restored.sheetOrder?.map(id => restored.sheets?.[id]?.hidden)).toEqual([2, 1, undefined]);
  const sheet = await save(JSON.stringify(restored), withTemplate ? original : undefined);
  expect(sheet.state).toBe('veryHidden');
  expect(sheet.workbook.getWorksheet('Ordinary hidden')?.state).toBe('hidden');
  expect(sheet.workbook.getWorksheet('Visible')?.state).toBe('visible');
});

it('clears and adds merges and hidden rows on save when the file styles did not fit the grid', async () => {
  const original = await template();
  const full = await load(original);
  const grid = workbookGrid((await load(original, Buffer.byteLength(full.grid!) - 1)).grid);
  expect(grid.custom?.xlsxStylesOmitted).toBe(true);
  const unedited = await save(JSON.stringify(grid), original);
  expect(unedited.model.merges).toEqual(['A2:B2']);
  expect(unedited.getRow(2)).toMatchObject({ height: 24, hidden: true });

  tab(grid).mergeData = [{ startRow: 3, endRow: 4, startColumn: 0, endColumn: 0 }];
  // The grid drops an entry or clears its flag when a row or column is shown again.
  tab(grid).rowData = { 3: { hd: 1 } };
  tab(grid).columnData![1]!.hd = 0;
  // A cell that the merge used to cover can be used again.
  tab(grid).cellData![1] = { 1: { v: 'free' } };
  const sheet = await save(JSON.stringify(grid), original);
  expect(sheet.model.merges).toEqual(['A4:A5']);
  expect(sheet.getRow(2).hidden).toBe(false);
  expect(sheet.getRow(4).hidden).toBe(true);
  expect(sheet.getColumn(2)).toMatchObject({ width: 20, hidden: false });
  expect(sheet.getCell('B2').value).toBe('free');
  // The styles the grid never held stay as the file had them.
  expect(sheet.getCell('A1')).toMatchObject({ font: { bold: true, name: 'Arial', size: 14 }, border: { bottom: { style: 'thin' } } });
});

it('leaves the file layout alone for a grid that never held it', async () => {
  const original = await template();
  const workbook = await load(original, 1);
  const captured = restoreWorkbook(workbook, 'Workbook');
  // What a screen capture adds to every tab.
  Object.assign(tab(captured), { mergeData: [], rowData: {} });
  const sheet = await save(JSON.stringify(captured), original);
  expect(sheet.model.merges).toEqual(['A2:B2']);
  expect(sheet.getRow(2).hidden).toBe(true);
});

describe('worksheet tab colors', () => {
  async function colored() {
    const book = new ExcelJS.Workbook();
    for (const [name, tabColor] of [['Data', { argb: 'FF00FF00' }], ['Theme', { theme: 4, tint: 0.4 }], ['Indexed', { indexed: 10 }], ['Plain', undefined]] as const) {
      book.addWorksheet(name, tabColor && { properties: { tabColor: tabColor as never } }).getCell('A1').value = name;
    }
    return new Uint8Array(await book.xlsx.writeBuffer());
  }
  const colors = (sheet: ExcelJS.Worksheet) => sheet.workbook.worksheets.map(({ properties }) => properties.tabColor);

  it('keeps every color of a file whose tabs were not recolored', async () => {
    const original = await colored();
    const { grid } = await load(original);
    expect(colors(await save(grid!, original))).toEqual([{ argb: 'FF00FF00' }, { theme: 4, tint: 0.4 }, { indexed: 10 }, undefined]);
  });

  it.each([true, false])('writes the colors chosen in the grid and clears a removed one (original file: %s)', async withOriginal => {
    const original = await colored();
    const grid = workbookGrid((await load(original)).grid);
    const [data, theme, , plain] = grid.sheetOrder!.map(id => grid.sheets![id]!);
    data!.tabColor = '';
    theme!.tabColor = 'rgb(18, 52, 86)';
    plain!.tabColor = '#f80';
    const saved = colors(await save(JSON.stringify(grid), withOriginal ? original : undefined));
    expect(saved).toEqual([undefined, { argb: 'FF123456' }, withOriginal ? { indexed: 10 } : undefined, { argb: 'FFFF8800' }]);
  });

  it('writes a recolored tab when the file styles did not fit the grid', async () => {
    const original = await colored();
    const full = await load(original);
    const grid = workbookGrid((await load(original, Buffer.byteLength(full.grid!) - 1)).grid);
    tab(grid).tabColor = '#123456';
    expect(colors(await save(JSON.stringify(grid), original))[0]).toEqual({ argb: 'FF123456' });
  });
});
