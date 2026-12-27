import { OfficeError } from '../core/errors.js';
import { checkCoordinates } from './limits.js';
import type { SheetCodec, SheetEdit } from './ports.js';
import { encodeResult, exportCsv, readCsv, saveCsv } from './csv.js';
import { exportXlsx, importXlsx, readXlsx, saveXlsx, type WorkbookFileProcessor } from './xlsx.js';
import { numberFormats, workbookGrid } from './workbook.js';
import { addXlsxCharts } from './xlsx-charts.js';
import { worksheet } from './ranges.js';
import type { WorkbookAdapters } from './repository.js';

function validateEdit({ row, column, formula, value }: SheetEdit) {
  checkCoordinates(row, column);
  if (formula !== undefined && (!formula.startsWith('=') || formula.length === 1)) {
    throw new OfficeError('invalid-data', 'A spreadsheet formula must begin with = and contain an expression.');
  }
  if (typeof value === 'number' && !Number.isFinite(value)) {
    throw new OfficeError('invalid-data', 'A spreadsheet number must be finite.');
  }
}

async function codecOperation<T>(run: () => Promise<T>, message: string, code: 'bad-format' | 'io-failed') {
  try {
    return await run();
  } catch (cause) {
    // Preserve stable failure codes from the shared file processor and the model.
    if (cause instanceof Error && 'code' in cause) throw cause;
    throw new OfficeError(code, message, { cause });
  }
}

export type { WorkbookFileProcessor } from './xlsx.js';

export function createNodeSheetCodec(processor: WorkbookFileProcessor): SheetCodec {
  return {
    importWorkbook: input => codecOperation(() => importXlsx(input, processor.readXlsx), 'Could not import the XLSX spreadsheet.', 'bad-format'),
    open: input => codecOperation(async () => input.format === 'csv' ? [readCsv(input, processor.detectCsvDelimiter)] : readXlsx(input, processor.readXlsx),
      `Could not read the ${input.format.toUpperCase()} spreadsheet.`, 'bad-format'),
    save: input => codecOperation(async () => {
      for (const edit of input.edits) validateEdit(edit);
      if (!input.edits.length) return input.bytes;
      return input.format === 'csv' ? saveCsv(input, processor.detectCsvDelimiter) : saveXlsx(input);
    }, `Could not save a copy of the ${input.format.toUpperCase()} spreadsheet.`, 'io-failed'),
    result: encodeResult,
  };
}

export const encodeWorkbook = (processor: WorkbookFileProcessor): NonNullable<WorkbookAdapters['encode']> =>
  ({ content, format, sheet, original }) =>
  codecOperation(async () => {
    if (format === 'csv') return { bytes: exportCsv(worksheet(content, sheet)), mime: 'text/csv' };
    const bytes = await exportXlsx(content.workbook.worksheets, processor.writeXlsx, original, numberFormats(content.workbook), workbookGrid(content.workbook.grid));
    return { bytes: await addXlsxCharts(bytes, content.charts, content.workbook.worksheets),
      mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
  }, `Could not export the spreadsheet as ${format.toUpperCase()}.`, 'io-failed');
