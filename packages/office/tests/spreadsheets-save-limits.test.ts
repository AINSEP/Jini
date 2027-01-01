import { readXlsx } from '@jini-ai/file-processor/read/xlsx';
import { xlsxExporter } from '@jini-ai/file-processor/write/xlsx';
import { detectCsvDelimiter } from '@jini-ai/file-processor/csv-dialect';
import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { createNodeSheetCodec } from '../src/spreadsheets/node.js';
import type { SheetLimits } from '../src/spreadsheets/limits.js';
import type { SheetEdit } from '../src/spreadsheets/ports.js';

const codec = createNodeSheetCodec({ readXlsx, writeXlsx: xlsxExporter.write, detectCsvDelimiter });

async function file(format: 'csv' | 'xlsx') {
  if (format === 'csv') return new TextEncoder().encode('alpha,2\nbeta,3\n');
  const book = new ExcelJS.Workbook();
  book.addWorksheet('Sheet1').addRows([['alpha', 2], ['beta', 3]]);
  return new Uint8Array(await book.xlsx.writeBuffer());
}

const edit = (row: number, column: number, value: SheetEdit['value']): SheetEdit => ({ sheet: 'Sheet1', row, column, value });

describe.each(['csv', 'xlsx'] as const)('limits on a saved %s copy', format => {
  it.each<[string, SheetLimits, SheetEdit]>([
    ['cells', { cells: 4 }, edit(2, 0, 'gamma')],
    ['rows per tab', { rows: 2 }, edit(2, 0, 'gamma')],
    ['columns per tab', { columns: 2 }, edit(0, 2, 'extra')],
    ['characters per cell', { cellChars: 5 }, edit(0, 0, 'longer')],
  ])('refuses an edit that goes past the %s limit, which reading the copy would refuse', async (label, limits, past) => {
    const bytes = await file(format);
    await expect(codec.open({ format, bytes, limits })).resolves.toHaveLength(1);
    await expect(codec.save({ format, bytes, edits: [past], limits })).rejects.toMatchObject({
      code: 'invalid-range', message: expect.stringContaining(label),
    });
    // The same edit is fine without the limit, and the copy it makes is then refused on reading.
    const copy = await codec.save({ format, bytes, edits: [past] });
    await expect(codec.open({ format, bytes: copy, limits })).rejects.toThrow(label);
  });

  it('counts the cells of the copy, so clearing one makes room for another', async () => {
    const bytes = await file(format);
    const copy = await codec.save({ format, bytes, edits: [edit(0, 0, null), edit(1, 1, 30), edit(2, 0, 'gamma')], limits: { cells: 4 } });
    const [sheet] = await codec.open({ format, bytes: copy, limits: { cells: 4 } });
    expect(sheet?.cells.map(({ value }) => value)).toEqual([2, 'beta', 30, 'gamma']);
  });

  it('refuses an unedited copy that is already past a limit, and returns any other unchanged', async () => {
    const bytes = await file(format);
    await expect(codec.save({ format, bytes, edits: [], limits: { cells: 3 } })).rejects.toThrow(/cells limit \(3\)/u);
    expect(await codec.save({ format, bytes, edits: [], limits: { cells: 4 } })).toBe(bytes);
  });
});

it('refuses a far CSV edit before laying out the rows and columns in between', async () => {
  const bytes = await file('csv');
  await expect(codec.save({ format: 'csv', bytes, edits: [edit(1_000_000, 16_000, 'far')], limits: { rows: 1000 } }))
    .rejects.toThrow(/rows per tab limit/u);
});

it('checks the length of a formula saved to XLSX', async () => {
  const bytes = await file('xlsx');
  await expect(codec.save({ format: 'xlsx', bytes, edits: [{ ...edit(0, 2, null), formula: '=SUM(B1:B2)' }], limits: { formulaChars: 5 } }))
    .rejects.toThrow(/characters per formula/u);
});
