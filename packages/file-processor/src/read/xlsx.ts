import ExcelJS, { type Row, type Worksheet } from 'exceljs';
import { type ExtractedContent, type FileExtractor, type FileReadLimits } from '../base/contracts.js';
import { nextPage, requireWithin } from '../base/limits.js';
import { guardOfficeArchive } from './archive.js';

type Sheet = Extract<ExtractedContent, { kind: 'workbook' }>['sheets'][number];

function readRow({ row, limits }: { row: Row; limits: FileReadLimits }): string[] {
  requireWithin({ count: row.cellCount, max: limits.maxColumns, message: 'An Excel row has too many columns.' });
  // Use cached display values. Never evaluate formulas or follow hyperlinks from a workbook.
  return Array.from({ length: row.cellCount }, (_, index) => row.getCell(index + 1).text);
}

function readSheet({ worksheet, offset, limits }: { worksheet: Worksheet; offset: number; limits: FileReadLimits }): Sheet {
  const rows: string[][] = [];
  const total = Math.max(0, worksheet.rowCount - 1);
  const stop = Math.min(total, offset + limits.maxRows);
  const header = readRow({ row: worksheet.getRow(1), limits });
  let bytes = Buffer.byteLength(JSON.stringify(header));
  for (let index = offset; index < stop; index++) {
    const row = readRow({ row: worksheet.getRow(index + 2), limits });
    bytes += Buffer.byteLength(JSON.stringify(row));
    requireWithin({ count: bytes, max: limits.maxOutputBytes, message: 'These Excel rows exceed the output byte limit.' });
    rows.push(row);
  }
  return { name: worksheet.name, header, rows, ...nextPage({ offset, returned: rows.length, total }) };
}

export const xlsxExtractor: FileExtractor = {
  types: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  async extract({ bytes, limits }, { cursor = 0, sheet, signal } = {}): Promise<ExtractedContent> {
    const buffer = await guardOfficeArchive({ bytes, limits, format: 'xlsx' }, signal === undefined ? {} : { signal });
    const workbook = new ExcelJS.Workbook();
    // Workbook loading preserves sparse rows and names even when archive parts are out of order.
    await workbook.xlsx.load(Uint8Array.from(buffer).buffer, { ignoreNodes: ['drawing', 'picture', 'hyperlinks', 'extLst'] });
    signal?.throwIfAborted();
    const allSheets = workbook.worksheets;
    const worksheets = sheet === undefined ? allSheets.slice(0, limits.maxSheets) : allSheets.slice(sheet, sheet + 1);
    return { kind: 'workbook', totalSheets: allSheets.length, sheets: worksheets.map(worksheet => readSheet({ worksheet, offset: cursor, limits })) };
  },
};
