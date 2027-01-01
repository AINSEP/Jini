import ExcelJS, { type Worksheet } from 'exceljs';
import JSZip from 'jszip';
import Papa from 'papaparse';
import { describe, expect, it } from 'vitest';
import { createFileReader, csvExporter } from '../src/base/index.js';
import { resolveLimits } from '../src/base/limits.js';
import { readXlsx, xlsxExtractor, type XlsxSheet } from '../src/read/xlsx.js';
import { xlsxExporter } from '../src/write/xlsx.js';

async function fixture(populate: (sheet: Worksheet, book: ExcelJS.Workbook) => void): Promise<Uint8Array> {
  const workbook = new ExcelJS.Workbook();
  populate(workbook.addWorksheet('Data'), workbook);
  return new Uint8Array(await workbook.xlsx.writeBuffer());
}

async function modifyXlsx(part: string, modify: (xml: string) => string): Promise<Uint8Array> {
  const bytes = await fixture(sheet => {
    sheet.addRow(['Merged']);
    sheet.mergeCells('A1:B1');
  });
  const zip = await JSZip.loadAsync(bytes);
  const xml = await zip.file(part)!.async('string');
  zip.file(part, modify(xml));
  return zip.generateAsync({ type: 'uint8array', compression: 'STORE' });
}

const worksheetPart = 'xl/worksheets/sheet1.xml';

function displayXlsx(bytes: Uint8Array) {
  return xlsxExtractor.extract({ bytes, name: 'Data.xlsx', limits: resolveLimits({}) });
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

  it('keeps highly repetitive output readable within the Office archive expansion limit', async () => {
    const cell = { row: 0, column: 0, value: 'x'.repeat(32_767) };
    const document = [{ name: 'Repetitive', rows: 1, columns: 1, cells: [cell] }];
    const { bytes } = await xlsxExporter.write({ document, limits: {} });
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

  it('bounds the number of worksheets even when all sheets are blank', async () => {
    const document = Array.from({ length: 21 }, (_, index) => ({
      name: `Sheet ${index}`, rows: 0, columns: 0, cells: [],
    }));
    await expect(xlsxExporter.write({ document, limits: {} }))
      .rejects.toMatchObject({ code: 'too_large', message: 'The Excel workbook contains too many worksheets.' });
  });

  it('refuses duplicate coordinates and invalid formula input', async () => {
    const cell = { row: 0, column: 0, value: 1 };
    await expect(xlsxExporter.write({ document: [{ ...source, cells: [cell, cell] }], limits: {} }))
      .rejects.toMatchObject({ code: 'denied', message: 'An Excel worksheet contains duplicate cell coordinates.' });
    await expect(xlsxExporter.write({ document: [{ ...source, cells: [{ ...cell, formula: '1+1' }] }], limits: {} }))
      .rejects.toMatchObject({ code: 'denied', message: 'An Excel formula must start with an equals sign and contain an expression.' });
  });
});

describe('Excel range preflight', () => {
  it('keeps merged display cells while returning just originals in the typed model', async () => {
    const bytes = await modifyXlsx(worksheetPart, xml => xml);
    expect(await displayXlsx(bytes)).toEqual({
      kind: 'workbook', totalSheets: 1, sheets: [{ name: 'Data', header: ['Merged', 'Merged'], rows: [] }],
    });
    expect(await readXlsx({ bytes })).toEqual([{
      name: 'Data', rows: 1, columns: 2, cells: [{ row: 0, column: 0, value: 'Merged' }],
    }]);
  });

  it('writes a date-only display format while preserving a non-midnight timestamp', async () => {
    const date = new Date('2031-03-01T14:30:00Z');
    const document: XlsxSheet[] = [{
      name: 'Data', rows: 2, columns: 4, cells: [
        ...['Date', 'Number', 'Ready', 'Note'].map((value, column) => ({ row: 0, column, value })),
        { row: 1, column: 0, value: date },
        { row: 1, column: 1, value: 7 },
        { row: 1, column: 2, value: true },
      ],
    }];
    const { bytes } = await xlsxExporter.write({ document, limits: {} }, { dateFormat: 'yyyy-mm-dd' });
    const styles = (await JSZip.loadAsync(bytes)).file('xl/styles.xml');
    expect(await styles?.async('string')).toMatch(/formatCode="yyyy-mm-dd"/u);
    expect(await readXlsx({ bytes })).toEqual(document);
  });

  it('reads repetitive cells by default and still checks the absolute expansion cap', async () => {
    const values = Array.from({ length: 120 }, (_, index) => '<'.repeat(400) + index);
    const bytes = await fixture(sheet => {
      for (const value of values) sheet.addRow([value]);
    });
    const [sheet] = await readXlsx({ bytes });
    expect(sheet?.cells.map(({ value }) => value)).toEqual(values);
    await expect(readXlsx({ bytes, limits: { maxExpandedBytes: 128 * 1024 } }))
      .rejects.toMatchObject({ code: 'too_large', message: 'The Office archive exceeds the expanded byte limit.' });
  });

  it('accepts a highly compressible workbook within explicit archive byte budgets', async () => {
    const repeated = '<'.repeat(31_000);
    const values = Array.from({ length: 120 }, (_, index) => repeated + index);
    const bytes = await fixture(sheet => {
      sheet.addRow(['Text']);
      for (const value of values) sheet.addRow([value]);
    });
    const archiveBudget = { maxInputBytes: 12 * 1024 ** 2, maxExpandedBytes: 48 * 1024 ** 2 };
    await expect(readXlsx({ bytes })).rejects.toMatchObject({ code: 'too_large', message: expect.stringContaining('500:1') });
    const [sheet] = await readXlsx({ bytes, archiveBudget });
    expect(sheet?.cells.map(({ value }) => value)).toEqual(['Text', ...values]);
    await expect(readXlsx({ bytes, archiveBudget: { ...archiveBudget, maxInputBytes: bytes.byteLength - 1 } }))
      .rejects.toMatchObject({ code: 'too_large', message: 'The Office file exceeds the input byte limit.' });
    await expect(readXlsx({ bytes, archiveBudget: { ...archiveBudget, maxExpandedBytes: 12 * 1024 ** 2 } }))
      .rejects.toMatchObject({ code: 'too_large', message: 'The Office archive exceeds the expanded byte limit.' });
  }, 60_000);

  it('deflates XML-escaped text to fit the workbook output limit', async () => {
    const repeated = '<'.repeat(31_000);
    const values = ['Text', ...Array.from({ length: 120 }, (_, index) => repeated + index)];
    const document: XlsxSheet[] = [{
      name: 'Data', rows: values.length, columns: 1,
      cells: values.map((value, row) => ({ row, column: 0, value })),
    }];
    const maxOutputBytes = 12 * 1024 ** 2;
    await expect(xlsxExporter.write({ document, limits: { maxOutputBytes } }))
      .rejects.toMatchObject({ code: 'too_large', message: 'The encoded Excel workbook exceeds the output byte limit.' });
    const { bytes } = await xlsxExporter.write({ document, limits: { maxOutputBytes } }, { compression: 'deflate' });
    expect(bytes.byteLength).toBeLessThan(maxOutputBytes);
    expect(await readXlsx({ bytes, archiveBudget: { maxInputBytes: maxOutputBytes, maxExpandedBytes: 48 * 1024 ** 2 } }))
      .toEqual(document);
  }, 120_000);

  it('enforces the encoded output cap when deflate is selected', async () => {
    await expect(xlsxExporter.write({ document: [source], limits: { maxOutputBytes: 256 } }, { compression: 'deflate' }))
      .rejects.toMatchObject({ code: 'too_large', message: 'The encoded Excel workbook exceeds the output byte limit.' });
  });

  it('keeps the full dimensions of a sparse four-by-three merged worksheet', async () => {
    const bytes = await fixture(sheet => {
      sheet.getCell('A1').value = 'Title';
      sheet.getCell('A4').value = 'Last';
      sheet.mergeCells('A1:C3');
    });
    expect(await readXlsx({ bytes })).toEqual([{
      name: 'Data', rows: 4, columns: 3,
      cells: [{ row: 0, column: 0, value: 'Title' }, { row: 3, column: 0, value: 'Last' }],
    }]);
  });

  it('bounds expansion of merged cells before the paged reader constructs worksheet cells', async () => {
    const bytes = await modifyXlsx(worksheetPart, xml => xml.replace('<mergeCell ref="A1:B1"', '<mergeCell ref="A1&#58;GR1001"'));
    await expect(displayXlsx(bytes)).rejects.toMatchObject({ code: 'too_large', message: 'The Excel worksheets contain too many merged cells.' });
    await expect(readXlsx({ bytes })).rejects.toMatchObject({ code: 'too_large', message: 'The Excel worksheets contain too many merged cells.' });
  });

  it('bounds overlap work for many individually small merge ranges', async () => {
    const bytes = await modifyXlsx(worksheetPart, xml => {
      const merges = Array.from({ length: 2_049 }, (_, index) => `<mergeCell ref="A${index + 1}:B${index + 1}"/>`).join('');
      return xml.replace(/<mergeCells[^>]*>.*?<\/mergeCells>/u, `<mergeCells>${merges}</mergeCells>`);
    });
    await expect(displayXlsx(bytes)).rejects.toMatchObject({ code: 'too_large', message: 'An Excel worksheet contains too many merged ranges.' });
  });

  it.each([
    { from: '<row r="1"', to: '<row r="1048577"', message: 'An Excel row address exceeds the format row limit.' },
    { from: '<c r="A1"', to: '<c r="A1048577"', message: 'An Excel cell address exceeds the format row limit.' },
    { from: '<c r="A1"', to: '<c r="XFE1"', message: 'An Excel cell address exceeds the format column limit.' },
  ])('validates sparse worksheet coordinates when $message', async ({ from, to, message }) => {
    const bytes = await modifyXlsx(worksheetPart, xml => xml.replace(from, to));
    await expect(displayXlsx(bytes)).rejects.toMatchObject({ code: 'too_large', message });
  });

  it('bounds the number of serialized cells, including repeated coordinates', async () => {
    const bytes = await modifyXlsx(worksheetPart, xml => xml.replace('</row>', `${'<c r="A1"/>'.repeat(200_001)}</row>`));
    await expect(readXlsx({ bytes })).rejects.toMatchObject({ code: 'too_large', message: 'The Excel worksheets contain too many cells.' });
  });

  it('ignores unused ranges in column, validation and name metadata while preserving cells', async () => {
    const bytes = await modifyXlsx(worksheetPart, xml => xml
      .replace('<sheetData>', '<cols><col min="1" max="1048576" width="22"/></cols><sheetData>')
      .replace('</worksheet>', '<dataValidations count="1"><dataValidation sqref="A1:GR1001" type="any"/></dataValidations></worksheet>'));
    const zip = await JSZip.loadAsync(bytes);
    const book = await zip.file('xl/workbook.xml')!.async('string');
    zip.file('xl/workbook.xml', book.replace('</workbook>',
      '<definedNames><definedName name="NamedCells">Data!$A$1:$GR$1001</definedName></definedNames></workbook>'));
    const changed = await zip.generateAsync({ type: 'uint8array', compression: 'STORE' });
    expect(await displayXlsx(changed)).toEqual({
      kind: 'workbook', totalSheets: 1, sheets: [{ name: 'Data', header: ['Merged', 'Merged'], rows: [] }],
    });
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

it('updates an original workbook while retaining cell formats and formula results', async () => {
  const original = await fixture((sheet, workbook) => {
    workbook.addWorksheet('Removed');
    sheet.getColumn(1).width = 24;
    sheet.getCell('A1').value = 0.35;
    sheet.getCell('A1').numFmt = '0.0%';
    sheet.getCell('B1').value = 'erase this';
    sheet.getCell('A2').value = 9;
    sheet.getCell('A2').numFmt = '0.0%';
  });
  const { bytes } = await xlsxExporter.write({ limits: {}, document: { original, sheets: [{
    name: 'Data', rows: 2, columns: 2, cells: [
      { row: 0, column: 0, value: 0.5 },
      { row: 1, column: 0, formula: '=A1*2', value: 1, numberFormat: '0.00' },
    ],
  }] } });
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(new Uint8Array(bytes).buffer);
  expect(workbook.worksheets.map(sheet => sheet.name)).toEqual(['Data']);
  const sheet = workbook.getWorksheet('Data')!;
  expect(sheet.getColumn(1).width).toBe(24);
  expect([sheet.getCell('A1').value, sheet.getCell('A1').numFmt]).toEqual([0.5, '0.0%']);
  expect(sheet.getCell('B1').value).toBeNull();
  expect([sheet.getCell('A2').value, sheet.getCell('A2').numFmt]).toEqual([{ formula: 'A1*2', result: 1 }, '0.00']);
});

it('preserves workbook cells for trusted imports through the file reader', async () => {
  const bytes = await fixture(sheet => {
    sheet.addRow(['Contact']);
    sheet.addRow(['ada@example.com']);
  });
  const options = { attachments: { resolveAttachment: () => ({ name: 'data.xlsx', bytes }) } };
  const source = { attachmentId: 'workbook' };
  const raw = createFileReader({ roots: {} }, { extractors: [xlsxExtractor], cellMode: 'raw' });
  const redacted = createFileReader({ roots: {} }, { extractors: [xlsxExtractor] });
  expect(await raw.read(source, options)).toMatchObject({
    ok: true, content: { kind: 'workbook', sheets: [{ name: 'Data', header: ['Contact'], rows: [['ada@example.com']] }] },
  });
  expect(await redacted.read(source, options)).toMatchObject({
    ok: true, content: { kind: 'workbook', sheets: [{ name: 'Data', header: ['Contact'], rows: [['[REDACTED:email]']] }] },
  });
});

it.each([';', '|', '\t'])('reopens a one-column CSV containing %j as one column', async separator => {
  const label = 'North' + separator + 'West';
  const { bytes } = await csvExporter.write({ document: [['Region'], [label]], limits: {} });
  const reader = createFileReader({ roots: {} });
  const result = await reader.read({ attachmentId: 'regions' }, {
    attachments: { resolveAttachment: () => ({ name: 'areas.csv', mime: 'text/csv', bytes }) },
  });
  expect(result).toMatchObject({ ok: true, content: { header: ['Region'], rows: [[label]] } });
});
