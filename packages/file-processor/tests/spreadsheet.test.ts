import ExcelJS, { type Worksheet } from 'exceljs';
import Papa from 'papaparse';
import { describe, expect, it } from 'vitest';
import { csvExporter } from '../src/base/index.js';
import { readXlsx, type XlsxSheet } from '../src/read/xlsx.js';
import { xlsxExporter } from '../src/write/xlsx.js';

async function fixture(populate: (sheet: Worksheet, book: ExcelJS.Workbook) => void): Promise<Uint8Array> {
  const workbook = new ExcelJS.Workbook();
  populate(workbook.addWorksheet('Data'), workbook);
  return new Uint8Array(await workbook.xlsx.writeBuffer());
}

const source: XlsxSheet = {
  name: 'Data',
  rows: 9,
  columns: 2,
  cells: [
    { row: 0, column: 0, value: '=SUM(1, 2)' },
    { row: 0, column: 1, value: 0, formula: '=SUM(0, 0)' },
    { row: 1, column: 0, value: false },
    { row: 2, column: 0, value: false, formula: '=FALSE()' },
    { row: 3, column: 0, value: null, formula: '=RAND()' },
    { row: 4, column: 0, value: new Date('2026-03-01T00:00:00.000Z') },
    { row: 5, column: 0, value: { error: '#DIV/0!' }, formula: '=1/0' },
    { row: 6, column: 0, value: { error: '#N/A' } },
    { row: 8, column: 0, value: 0 },
    { row: 8, column: 1, value: 4, formula: '=2*2', formulaRange: 'B9' },
  ],
};

describe('typed Excel import and export', () => {
  it('round-trips sparse coordinates, scalar types, cached results and formulas', async () => {
    const document = [source, { name: 'Blank', rows: 0, columns: 0, cells: [] }];
    const { bytes, mime } = await xlsxExporter.write({ document, limits: {} });
    expect(mime).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    expect(await readXlsx({ bytes })).toEqual(document);
  });

  it('resolves shared formula references without evaluating the results', async () => {
    const bytes = await fixture(sheet => sheet.fillFormula('A1:A2', 'B1+1', [99, 17]));
    expect(await readXlsx({ bytes })).toEqual([{
      name: 'Data', rows: 2, columns: 1, cells: [
        { row: 0, column: 0, value: 99, formula: '=B1+1' },
        { row: 1, column: 0, value: 17, formula: '=B2+1' },
      ],
    }]);
  });

  it('rejects incompatible package parts before loading ExcelJS', async () => {
    const bytes = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
    await expect(readXlsx({ bytes })).rejects.toMatchObject({ code: 'denied', message: 'The Office ZIP end of central directory is incomplete.' });
  });

  it.each([
    { limits: { maxRows: 1 }, message: 'An Excel worksheet exceeds the row limit.' },
    { limits: { maxColumns: 1 }, message: 'An Excel worksheet exceeds the column limit.' },
    { limits: { maxSheets: 1 }, message: 'The Excel workbook contains too many worksheets.' },
    { limits: { maxOutputBytes: 1 }, message: 'The typed Excel workbook exceeds the output byte limit.' },
  ])('refuses a workbook when $message', async ({ limits, message }) => {
    const bytes = await fixture((sheet, book) => {
      sheet.getCell('B2').value = 'input';
      book.addWorksheet('Second');
    });
    await expect(readXlsx({ bytes, limits })).rejects.toMatchObject({ code: 'too_large', message });
  });

  it('bounds total slots even when the workbook has only one populated cell', async () => {
    const bytes = await fixture(sheet => { sheet.getCell('GS1000').value = 'late'; });
    await expect(readXlsx({ bytes })).rejects.toMatchObject({ code: 'too_large', message: 'The Excel workbook exceeds the total cell limit.' });
  });

  it.each([
    { value: 'x'.repeat(32_768), message: 'A spreadsheet cell exceeds the text length limit.' },
    { value: { formula: 'A1+'.repeat(2_730) + '99', result: 1 }, message: 'An Excel formula exceeds the formula length limit.' },
  ])('applies independent per-cell limits on Excel XML when $message', async ({ value, message }) => {
    // Keep repetitive fixtures uncompressed so the ZIP ratio guard does not mask cell validation.
    const workbook = new ExcelJS.Workbook();
    workbook.addWorksheet('Data').getCell('A1').value = value;
    const bytes = new Uint8Array(await workbook.xlsx.writeBuffer({ zip: { compression: 'STORE' } }));
    await expect(readXlsx({ bytes })).rejects.toMatchObject({ code: 'too_large', message });
  });

  it.each([
    { limits: { maxBlocks: 1 }, message: 'The Excel workbook contains too many supplied cells.' },
    { limits: { maxInputBytes: 1 }, message: 'The Excel source cells exceed the input byte limit.' },
    { limits: { maxOutputBytes: 1 }, message: 'The encoded Excel workbook exceeds the output byte limit.' },
  ])('refuses to export when $message', async ({ limits, message }) => {
    await expect(xlsxExporter.write({ document: [source], limits })).rejects.toMatchObject({ code: 'too_large', message });
  });

  it.each([
    { patch: { rows: 50_001 }, message: 'An Excel worksheet exceeds the row limit.' },
    { patch: { columns: 257 }, message: 'An Excel worksheet exceeds the column limit.' },
    { patch: { rows: 1_000, columns: 201 }, message: 'The Excel workbook exceeds the total cell limit.' },
  ])('checks output sheet dimensions when $message', async ({ patch, message }) => {
    await expect(xlsxExporter.write({ document: [{ ...source, ...patch }], limits: {} })).rejects.toMatchObject({ code: 'too_large', message });
  });

  it('refuses duplicate coordinates and invalid formula input', async () => {
    const cell = { row: 0, column: 0, value: 1 };
    await expect(xlsxExporter.write({ document: [{ ...source, cells: [cell, cell] }], limits: {} }))
      .rejects.toMatchObject({ code: 'denied', message: 'An Excel worksheet contains duplicate cell coordinates.' });
    await expect(xlsxExporter.write({ document: [{ ...source, cells: [{ ...cell, formula: '1+1' }] }], limits: {} }))
      .rejects.toMatchObject({ code: 'denied', message: 'An Excel formula must start with an equals sign and contain an expression.' });
  });
});

describe('formula-safe CSV export', () => {
  it('escapes dangerous fields after leading whitespace or invisible prefixes and preserves literals', async () => {
    const unsafe = ['=1+1', '+1+1', '-1+1', '@SUM(1)', '   =1+1', '\tformula', '\rformula', '\nformula',
      '＝1+1', '＋1+1', '－1+1', '＠SUM(1)', '\ufeff=1+1', '\u200b+1+1', ' \tplain', '=formula,"x"'];
    const rows = [unsafe, [-12, true, null, ' leading text', '"safe,cell"']];
    const { mime, bytes } = await csvExporter.write({ document: rows, limits: {} });
    expect(mime).toBe('text/csv');
    const text = new TextDecoder().decode(bytes);
    const parsed = Papa.parse<string[]>(text, { delimiter: ',', newline: '\r\n' });
    expect(parsed.data).toEqual([unsafe.map(cell => `'${cell}`), ['-12', 'true', '', ' leading text', '"safe,cell"']]);
    expect(text).toContain('"\'=formula,""x"""');
  });

  it.each([
    { document: [Array<string>(257).fill('')], limits: {}, message: 'A CSV row exceeds the column limit.' },
    { document: Array<readonly string[]>(50_001).fill([]), limits: {}, message: 'The CSV exceeds the row limit.' },
    { document: [['first', 'second']], limits: { maxBlocks: 1 }, message: 'The CSV contains too many cells or empty records.' },
    { document: [['=output']], limits: { maxInputBytes: 1 }, message: 'The CSV source cells exceed the input byte limit.' },
    { document: [['=output']], limits: { maxOutputBytes: 7 }, message: 'The encoded CSV exceeds the output byte limit.' },
    { document: [['='.repeat(32_768)]], limits: {}, message: 'A spreadsheet cell exceeds the text length limit.' },
  ])('checks source and encoded CSV limits when $message', async ({ document, limits, message }) => {
    await expect(csvExporter.write({ document, limits })).rejects.toMatchObject({ code: 'too_large', message });
  });
});
