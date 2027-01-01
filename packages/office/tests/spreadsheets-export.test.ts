import { writeFile } from 'node:fs/promises';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { readXlsx } from '@jini-ai/file-processor/read/xlsx';
import { xlsxExporter } from '@jini-ai/file-processor/write/xlsx';
import { detectCsvDelimiter } from '@jini-ai/file-processor/csv-dialect';
import { createMemoryUnitOfWork } from '../src/testing.js';
import { createWorkbookPort, type WorkbookPort, type WorkbookRow } from '../src/spreadsheets/repository.js';
import { createNodeSheetCodec, encodeWorkbook } from '../src/spreadsheets/node.js';
import { sheetPatchSchema } from '../src/spreadsheets/tools.js';
import { calculateWorkbook } from '../src/spreadsheets/calculate.js';
import { createSheets } from '../src/spreadsheets/service.js';
import { toGridStyle } from '../src/spreadsheets/xlsx-style.js';
import type { SheetPatch } from '../src/spreadsheets/model.js';

const processor = { readXlsx, writeXlsx: xlsxExporter.write, detectCsvDelimiter };
const ref = 'export' as Parameters<WorkbookPort['open']>[0]['ref'];
const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

async function exported(patches: SheetPatch[]) {
  const port = createWorkbookPort(createMemoryUnitOfWork<{ spreadsheets: WorkbookRow }>().store('spreadsheets'), {
    calculate: calculateWorkbook, encode: encodeWorkbook(processor),
    sheets: createSheets({ codec: createNodeSheetCodec(processor), analysis: {} as never }),
  });
  await port.create({ ref, title: 'Budget' });
  let revision = 1;
  for (const patch of [{ op: 'sheet.set_range', range: 'A1:C3', values: [['Name', 'Q1', 'Q2'], ['Cara', 3, 4], ['Ada', 10, 12]] } as SheetPatch, ...patches]) {
    revision = (await port.edit({ ref, expectedRevision: revision, patch: sheetPatchSchema.parse(patch) })).revision;
  }
  const { bytes } = await port.export({ ref, format: 'xlsx' });
  if (process.env['XLSX_DUMP']) await writeFile(process.env['XLSX_DUMP'], bytes);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(new Uint8Array(bytes).buffer);
  return { bytes, workbook, port };
}

async function editImportedWorkbook(source: ExcelJS.Workbook, patches: SheetPatch[]) {
  const port = createWorkbookPort(createMemoryUnitOfWork<{ spreadsheets: WorkbookRow }>().store('spreadsheets'), {
    encode: encodeWorkbook(processor), sheets: createSheets({ codec: createNodeSheetCodec(processor), analysis: {} as never }),
  });
  let { revision } = await port.importFile({ ref, file: {
    name: 'Budget.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    bytes: new Uint8Array(await source.xlsx.writeBuffer()),
  } });
  for (const patch of patches) ({ revision } = await port.edit({ ref, expectedRevision: revision, patch }));
  const saved = await port.open({ ref });
  const workbook = new ExcelJS.Workbook();
  const { bytes } = await port.export({ ref, format: 'xlsx', expectedRevision: revision });
  await workbook.xlsx.load(new Uint8Array(bytes).buffer);
  return { port, saved, workbook };
}

/** Every XML part must parse, or a spreadsheet program refuses the whole file. */
async function xmlParts(bytes: Uint8Array) {
  const zip = await JSZip.loadAsync(bytes);
  const parser = new new JSDOM('').window.DOMParser();
  const parts: Record<string, string> = {};
  for (const [path, file] of Object.entries(zip.files)) {
    if (!/\.(?:xml|rels)$/u.test(path)) continue;
    parts[path] = await file.async('string');
    expect(parser.parseFromString(parts[path]!, 'application/xml').getElementsByTagName('parsererror'), path).toHaveLength(0);
  }
  return parts;
}

describe('XLSX export of the new formatting', () => {
  it('keeps original formatting and protection with renamed tabs in the saved order', async () => {
    const source = new ExcelJS.Workbook();
    const first = source.addWorksheet('North');
    first.getCell('A1').value = 12;
    first.getCell('A1').protection = { locked: false };
    first.getCell('A1').font = { bold: true, name: 'Arial' };
    await first.protect('', { formatCells: true });
    const second = source.addWorksheet('South');
    second.getCell('A1').value = 25;
    second.getCell('A1').protection = { hidden: true };
    second.getCell('A1').font = { italic: true, name: 'Calibri' };
    await second.protect('', { insertRows: true });
    const port = createWorkbookPort(createMemoryUnitOfWork<{ spreadsheets: WorkbookRow }>().store('spreadsheets'), {
      encode: encodeWorkbook(processor), sheets: createSheets({ codec: createNodeSheetCodec(processor), analysis: {} as never }),
    });
    await port.importFile({ ref, file: { name: 'Regions.xlsx',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      bytes: new Uint8Array(await source.xlsx.writeBuffer()) } });
    await port.edit({ ref, expectedRevision: 1, patch: { op: 'sheet.manage_sheet', action: 'rename', sheet: 'North', name: 'Totals' } });
    await port.edit({ ref, expectedRevision: 2, patch: { op: 'sheet.manage_sheet', action: 'move', sheet: 'South', position: 0 } });
    const { bytes } = await port.export({ ref, format: 'xlsx' });
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(new Uint8Array(bytes).buffer);
    expect(workbook.worksheets.map(({ name }) => name)).toEqual(['South', 'Totals']);
    const [south, totals] = workbook.worksheets;
    expect(south!.getCell('A1')).toMatchObject({ value: 25, font: { italic: true, name: 'Calibri' }, protection: { hidden: true } });
    expect(totals!.getCell('A1')).toMatchObject({ value: 12, font: { bold: true, name: 'Arial' }, protection: { locked: false } });
    expect(south!.model).toMatchObject({ sheetProtection: { sheet: true, insertRows: true, formatCells: undefined } });
    expect(totals!.model).toMatchObject({ sheetProtection: { sheet: true, formatCells: true, insertRows: undefined } });
  });

  it('does not borrow worksheet protection from a deleted tab with a reused name', async () => {
    const source = new ExcelJS.Workbook();
    source.addWorksheet('Data').getCell('A1').value = 5;
    await source.addWorksheet('Archive').protect('', { insertRows: true });
    const port = createWorkbookPort(createMemoryUnitOfWork<{ spreadsheets: WorkbookRow }>().store('spreadsheets'), {
      encode: encodeWorkbook(processor), sheets: createSheets({ codec: createNodeSheetCodec(processor), analysis: {} as never }),
    });
    await port.importFile({ ref, file: { name: 'Data.xlsx',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      bytes: new Uint8Array(await source.xlsx.writeBuffer()) } });
    await port.edit({ ref, expectedRevision: 1, patch: { op: 'sheet.manage_sheet', action: 'delete', sheet: 'Archive' } });
    await port.edit({ ref, expectedRevision: 2, patch: { op: 'sheet.manage_sheet', action: 'duplicate', sheet: 'Data', name: 'Archive' } });
    const { bytes } = await port.export({ ref, format: 'xlsx' });
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(new Uint8Array(bytes).buffer);
    const archive = workbook.getWorksheet('Archive')!;
    expect(archive.getCell('A1').value).toBe(5);
    expect(archive.model).toMatchObject({ sheetProtection: undefined });
  });

  it('moves imported defined names with deleted rows and columns', async () => {
    const source = new ExcelJS.Workbook();
    source.addWorksheet('Budget').getCell('B5').value = 'named data';
    source.addWorksheet('Other').getCell('C5').value = 'untouched data';
    source.definedNames.add('Budget!$B$5', 'BudgetCell');
    source.definedNames.add('Budget!$B$1:$B$5', 'BudgetRange');
    source.definedNames.add('Other!$C$5', 'OtherCell');
    const { port, saved, workbook } = await editImportedWorkbook(source, [
      { op: 'sheet.delete_rows', sheet: 'Budget', rows: '1:2' },
      { op: 'sheet.delete_columns', sheet: 'Budget', columns: 'A:A' },
    ]);
    expect(workbook.getWorksheet('Budget')!.getCell('A3').value).toBe('named data');
    expect(workbook.definedNames.getRanges('BudgetCell').ranges).toEqual(['Budget!$A$3']);
    expect(workbook.definedNames.getRanges('BudgetRange').ranges).toEqual(['Budget!$A$1:$A$3']);
    expect(workbook.definedNames.getRanges('OtherCell').ranges).toEqual(['Other!$C$5']);
    // A full editor capture may omit template-specific metadata.
    const { custom: _custom, ...grid } = JSON.parse(saved.workbook.grid!);
    const captured = await port.edit({ ref, expectedRevision: saved.revision, patch: { op: 'sheet.capture', grid: JSON.stringify(grid) } });
    const { bytes } = await port.export({ ref, format: 'xlsx', expectedRevision: captured.revision });
    const reopened = new ExcelJS.Workbook();
    await reopened.xlsx.load(new Uint8Array(bytes).buffer);
    expect(reopened.definedNames.getRanges('BudgetCell').ranges).toEqual(['Budget!$A$3']);
  });

  it('exports a new tab ahead of the imported tabs when moved first', async () => {
    const source = new ExcelJS.Workbook();
    source.addWorksheet('Budget').getCell('A1').value = 'budget';
    source.addWorksheet('Summary').getCell('A1').value = 'summary';
    const { saved, workbook } = await editImportedWorkbook(source, [
      { op: 'sheet.add_sheet', name: 'New' },
      { op: 'sheet.set_range', sheet: 'New', range: 'A1', values: [['new tab']] },
      { op: 'sheet.manage_sheet', action: 'move', sheet: 'New', position: 0 },
    ]);
    expect(saved.workbook.worksheets.map(({ name }) => name)).toEqual(['New', 'Budget', 'Summary']);
    expect(workbook.worksheets.map(tab => [tab.name, tab.getCell('A1').value]))
      .toEqual([['New', 'new tab'], ['Budget', 'budget'], ['Summary', 'summary']]);
  });

  it('writes borders, text angle, tab color and hidden tabs, and reads them back', async () => {
    const { workbook, bytes, port } = await exported([
      { op: 'sheet.format', range: 'A1:B2', borders: { sides: 'all', style: 'medium', color: '#ff0000' } },
      { op: 'sheet.format', range: 'C1', style: { rotation: 45 } },
      { op: 'sheet.add_sheet', name: 'Other' },
      { op: 'sheet.manage_sheet', action: 'color', sheet: 'Other', color: '#00ff00' },
      { op: 'sheet.manage_sheet', action: 'hide', sheet: 'Other' },
    ]);
    const first = workbook.getWorksheet('Sheet1')!;
    const medium = { style: 'medium', color: { argb: 'FFFF0000' } };
    expect(first.getCell('A1').border).toEqual({ top: medium, right: medium, bottom: medium, left: medium });
    expect(first.getCell('C1').alignment).toMatchObject({ textRotation: 45 });
    expect(workbook.getWorksheet('Other')!.state).toBe('hidden');
    expect(workbook.getWorksheet('Other')!.properties.tabColor).toEqual({ argb: 'FF00FF00' });
    expect(toGridStyle(first.getCell('A1').style).bd).toMatchObject({ t: { s: 8, cl: { rgb: '#FF0000' } } });
    const imported = await port.importFile({ ref: 'copy' as typeof ref,
      file: { name: 'copy.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', bytes } });
    const grid = JSON.parse(imported.workbook.grid!);
    const [one, two] = grid.sheetOrder.map((id: string) => grid.sheets[id]);
    expect(grid.styles[one.cellData[0][2].s]).toMatchObject({ tr: { a: -45 } });
    expect(two).toMatchObject({ hidden: 1, tabColor: '#00FF00' });
  });

  it('writes charts with one series per column, beside a picture on the same tab', async () => {
    const { bytes } = await exported([
      { op: 'sheet.add_image', cell: 'A8', data: png },
      { op: 'sheet.add_chart', range: 'A1:C3', title: 'Both <quarters>', style: 'stacked-bar' },
      { op: 'sheet.add_chart', range: 'A2:B3', title: 'Share', style: 'donut' },
      { op: 'sheet.add_sheet', name: "Bo's data" },
      { op: 'sheet.set_range', sheet: "Bo's data", range: 'A1:B2', values: [[1, 2], [3, 4]] },
      { op: 'sheet.add_chart', sheet: "Bo's data", range: 'A1:B2', title: 'Points', style: 'scatter' },
    ]);
    const parts = await xmlParts(bytes);
    const chart = parts['xl/charts/chart1.xml']!;
    expect(chart).toContain('<c:grouping val="stacked"/>');
    expect(chart).toContain('Both &lt;quarters&gt;');
    expect(chart.match(/<c:ser>/gu)).toHaveLength(2);
    expect(chart).toContain('<c:f>\'Sheet1\'!$B$1</c:f>');
    expect(chart).toContain('<c:f>\'Sheet1\'!$C$2:$C$3</c:f>');
    expect(parts['xl/charts/chart2.xml']).toContain('<c:doughnutChart>');
    expect(parts['xl/charts/chart3.xml']).toContain("<c:f>'Bo''s data'!$B$1:$B$2</c:f>");
    const drawings = Object.entries(parts).filter(([path]) => /^xl\/drawings\/drawing\d+\.xml$/u.test(path)).map(([, xml]) => xml);
    expect(drawings).toHaveLength(2);
    expect(drawings.some(xml => xml.includes('<xdr:pic>') && xml.includes('rIdChart1') && xml.includes('rIdChart2'))).toBe(true);
  });

  it('adds every chart style without a picture', async () => {
    const styles = ['bar', 'line', 'area', 'pie'] as const;
    const { bytes } = await exported(styles.map(style => ({ op: 'sheet.add_chart', range: 'A1:C3', title: style, style })));
    const parts = await xmlParts(bytes);
    expect(styles.map((_style, index) => /<c:(\w+Chart)>/u.exec(parts[`xl/charts/chart${index + 1}.xml`]!)![1]))
      .toEqual(['barChart', 'lineChart', 'areaChart', 'pieChart']);
    expect(parts['xl/charts/chart4.xml']!.match(/<c:ser>/gu)).toHaveLength(1);
  });
});

it.each(['available', 'absent', 'failed'])('exports uncached formulas with calculation %s', async mode => {
  const failures: unknown[] = [];
  const reports: unknown[] = [];
  const failure = new Error('Calculation failed');
  const port = createWorkbookPort(createMemoryUnitOfWork<{ spreadsheets: WorkbookRow }>().store('spreadsheets'), {
    encode: encodeWorkbook(processor),
    observability: { reportError: report => { reports.push(report); } },
    onCalculationFailure: ({ error }) => { failures.push(error); },
    ...(mode === 'available' && { calculate: calculateWorkbook }),
    ...(mode === 'failed' && { calculate: async () => { throw failure; } }),
  });
  await port.create({ ref, title: 'Budget', workbook: { format: 'xlsx', worksheets: [
    { name: 'Totals', rows: 1, columns: 2, cells: [
      { row: 0, column: 0, value: 3 }, { row: 0, column: 1, formula: '=A1*2', value: null },
    ] },
  ] } });
  const file = await port.export({ ref, format: 'csv' });
  expect(failures).toHaveLength(mode === 'failed' ? 1 : 0);
  if (mode === 'failed') expect(failures[0]).toBe(failure);
  expect(reports).toHaveLength(mode === 'failed' ? 1 : 0);
  if (mode === 'failed') {
    expect(reports[0]).toMatchObject({ context: { operation: 'fallback', level: 'warning',
      attributes: { wanted: 'spreadsheet.calculate', used: 'saved-values', reasonCode: 'CALCULATION_UNAVAILABLE' } } });
    expect((reports[0] as { error: unknown }).error).toBe(failure);
  }
  if (mode === 'available') {
    expect(new TextDecoder().decode(file.bytes)).toContain('3,6');
    expect(file.warnings).toBeUndefined();
  } else expect(file.warnings?.join(' ')).toContain('Totals!B1');
});
