import { checkCoordinates } from './limits.js';
import type { SheetCodec, SheetEdit } from './ports.js';
import { encodeResult, readCsv, saveCsv } from './csv.js';
import { readXlsx, saveXlsx } from './xlsx.js';

export function createNodeSheetCodec(_input: Record<string, never>): SheetCodec {
  return {
    open: async (input) => {
      if (input.format === 'csv') return [readCsv(input)];
      return readXlsx(input);
    },
    save: async (input) => {
      for (const { row, column } of input.edits) checkCoordinates(row, column);
      if (!input.edits.length) return input.bytes;
      const bytes = input.format === 'csv' ? saveCsv(input) : await saveXlsx(input);
      return bytes;
    },
    result: encodeResult,
  };
}


import { numberFormats } from './workbook.js';
import { exportCsv } from './csv.js';
import { exportXlsx } from './xlsx.js';
import { worksheet } from './ranges.js';
import type { WorkbookAdapters } from './repository.js';

export const encodeWorkbook: NonNullable<WorkbookAdapters['encode']> = async ({ content, format, sheet, original }) => {
  if (format === 'csv') return { bytes: exportCsv(worksheet(content, sheet)), mime: 'text/csv' };
  return { bytes: await exportXlsx(content.workbook.worksheets, original, numberFormats(content.workbook)),
    mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
};
