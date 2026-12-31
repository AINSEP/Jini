import { detectCsvDelimiter } from '@jini-ai/file-processor/csv-dialect';
import { describe, expect, it } from 'vitest';
import { exportCsv, readCsv, saveCsv } from '../src/spreadsheets/csv.js';
import { sheetTable } from '../src/spreadsheets/table.js';
import { initialWorkbook, readGridCell } from '../src/spreadsheets/workbook.js';

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const read = (text: string) => readCsv({ bytes: encode(text) }, detectCsvDelimiter);
const single = (text: string) => read(`label,value\nx,${text}\n`).cells[3]!.value;

describe('CSV numeric cells', () => {
  it.each([
    ['0', 0], ['7', 7], ['-5', -5], ['1.5', 1.5], ['-0.25', -0.25], ['1e-7', 1e-7],
    ['999999999999999', 999999999999999], ['0.00000123456789012345', 0.00000123456789012345],
  ])('reads %s as a number', (text, value) => {
    expect(single(text)).toBe(value);
  });

  it.each([
    '007', '00', '1.50', '1.0', '.5', '5.', '+5', ' 5', '5 ', '1e5', '1E5', '0x10', '0b1', 'NaN', 'Infinity', '-Infinity',
    '-0', '+1 555 010 0199', '555-010-0199', '1234567890123456', '9007199254740991', '9007199254740992',
    '12345678901234567890', '1e+21', '0.1234567890123456', 'true', '=1+1',
  ])('keeps %s as text', (text) => {
    expect(single(text)).toBe(text);
  });

  const original = 'id,code,price,total,note\n'
    + '007,1.50,19.99,-5,+5\n'
    + '12345678901234567890,1e5,0,9007199254740993, 5\n'
    + '-0,NaN,Infinity,0x10,=SUM(A1:A2)\n'
    + '"1,000","-2\n",,-3.5,"say ""hi"""\n';

  it('writes every original value back byte for byte when there are no edits', () => {
    const saved = saveCsv({ bytes: encode(original), edits: [] }, detectCsvDelimiter);
    expect(saved).toEqual(encode(original));
  });

  it('writes an edited number without changing the other cells', () => {
    const saved = saveCsv({ bytes: encode('007,1.50,4\n'), edits: [{ sheet: 'Sheet1', row: 0, column: 2, value: -8 }] }, detectCsvDelimiter);
    expect(decode(saved)).toBe('007,1.50,-8\n');
  });

  it('escapes formula-like text on export and leaves plain numbers unescaped', () => {
    const exported = exportCsv(read('=1+1,+5,-0,-1.50," =2",@a,-5,-2.5,5\n'));
    expect(decode(exported)).toBe("'=1+1,'+5,'-0,'-1.50,' =2,'@a,-5,-2.5,5\n");
  });

  it('builds number cells without forced text, and reads them back as numbers', () => {
    const workbook = initialWorkbook({ name: 'book', worksheets: [read('12,-3.5,007\n')] });
    const row = workbook.sheets!['sheet-0']!.cellData![0]!;
    expect(row).toEqual({ 0: { v: 12 }, 1: { v: -3.5 }, 2: { v: '007', t: 4 } });
    expect(readGridCell({ row: 0, column: 1, cell: row[1]! }).value).toBe(-3.5);
  });

  it('gives analysis tables the same column types and values as before', () => {
    const table = sheetTable({ sheet: read('2024,code,mixed,flag\n1,007,4,true\n-2.5,008,n/a,false\n'), csv: true });
    expect(table).toEqual({
      columns: [
        { name: '2024', type: 'DOUBLE' }, { name: 'code', type: 'VARCHAR' },
        { name: 'mixed', type: 'VARCHAR' }, { name: 'flag', type: 'BOOLEAN' },
      ],
      rows: [[1, '007', '4', true], [-2.5, '008', 'n/a', false]],
    });
  });
});

it.each([';', '|', '\t'])('keeps one column when a label contains %j', separator => {
  const label = 'North' + separator + 'West';
  const bytes = encode('Region\n"' + label + '"\n');
  const sheet = readCsv({ bytes }, detectCsvDelimiter);
  const saved = saveCsv({ bytes, edits: [{ sheet: 'Sheet1', row: 0, column: 0, value: 'Area' }] }, detectCsvDelimiter);
  expect(read(decode(saved))).toEqual(read('Area\n"' + label + '"\n'));
  expect(read(decode(exportCsv(sheet)))).toEqual(sheet);
});
