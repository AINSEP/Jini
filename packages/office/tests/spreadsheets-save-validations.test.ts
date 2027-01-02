import { readXlsx } from '@jini-ai/file-processor/read/xlsx';
import { xlsxExporter } from '@jini-ai/file-processor/write/xlsx';
import { detectCsvDelimiter } from '@jini-ai/file-processor/csv-dialect';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { expect, it } from 'vitest';
import { createNodeSheetCodec, encodeWorkbook } from '../src/spreadsheets/node.js';
import { loadWholeWorkbook } from '../src/spreadsheets/xlsx-validations.js';

const processor = { readXlsx, writeXlsx: xlsxExporter.write, detectCsvDelimiter };
const codec = createNodeSheetCodec(processor);
const sheetPart = 'xl/worksheets/sheet1.xml';

/** A workbook whose validation rules cover the given `sqref` lists. */
async function withRules(...lists: string[]) {
  const book = new ExcelJS.Workbook();
  book.addWorksheet('Sheet1').addRows([['alpha', 2]]);
  const zip = await JSZip.loadAsync(await book.xlsx.writeBuffer());
  const rules = lists.map((sqref, index) => `<dataValidation type="list" allowBlank="1" showErrorMessage="1" sqref="${sqref}"><formula1>"Yes,No ${index}"</formula1></dataValidation>`);
  const xml = (await zip.file(sheetPart)!.async('string')).replace('</sheetData>', `</sheetData><dataValidations count="${lists.length}">${rules.join('')}</dataValidations>`);
  zip.file(sheetPart, xml);
  return new Uint8Array(await zip.generateAsync({ type: 'uint8array' }));
}

async function rulesOf(bytes: Uint8Array) {
  const xml = await (await JSZip.loadAsync(bytes)).file(sheetPart)!.async('string');
  return [...xml.matchAll(/<dataValidation [^>]*sqref="([^"]*)"[^>]*><formula1>([^<]*)<\/formula1>/gu)].map(([, sqref, formula]) => [sqref, formula]).sort();
}

const edit = { sheet: 'Sheet1', row: 0, column: 0, value: 'beta' };

// REGRESSION: saving expanded every covered cell, so a rule over whole columns could exhaust memory.
it('saves and exports rules over whole columns without expanding or losing them', async () => {
  const bytes = await withRules('A1:XFD1048576', '$C$9 E2:D4', 'B1:B5');
  const rules = [['A1:XFD1048576', '"Yes,No 0"'], ['B1:B5', '"Yes,No 2"'], ['C9', '"Yes,No 1"'], ['D2:E4', '"Yes,No 1"']];
  const saved = await codec.save({ format: 'xlsx', bytes, edits: [edit] });
  expect((await rulesOf(saved)).map(([sqref, formula]) => [sqref, formula!.replaceAll('&quot;', '"')])).toEqual(rules);
  expect((await codec.open({ format: 'xlsx', bytes: saved }))[0]?.cells[0]?.value).toBe('beta');
  const { grid, worksheets } = await codec.importWorkbook!({ bytes, name: 'Book' });
  const content = { workbook: { worksheets, grid }, charts: [] } as never;
  const exported = await encodeWorkbook(processor)({ content, format: 'xlsx', original: bytes } as never);
  expect((await rulesOf(exported.bytes)).map(([sqref]) => sqref)).toEqual(rules.map(([sqref]) => sqref));
});

it('leaves a small rule set to ExcelJS', async () => {
  const book = await loadWholeWorkbook({ bytes: await withRules('A1:A3') });
  const { model } = (book.worksheets[0] as unknown as { dataValidations: { model: object } }).dataValidations;
  expect(Object.keys(model)).toEqual(['A1', 'A2', 'A3']);
});

it('runs the opening checks before a save or an export loads the whole file', async () => {
  const refusing = { ...processor, readXlsx: () => Promise.reject(Object.assign(new Error('too many cells'), { code: 'too_large' })) };
  const bytes = await withRules('A1:A3');
  await expect(createNodeSheetCodec(refusing).save({ format: 'xlsx', bytes, edits: [edit] })).rejects.toThrow('too many cells');
  const content = { workbook: { worksheets: [{ name: 'Sheet1', rows: 1, columns: 1, cells: [] }] }, charts: [] } as never;
  await expect(encodeWorkbook(refusing)({ content, format: 'xlsx', original: bytes } as never)).rejects.toThrow('too many cells');
});
