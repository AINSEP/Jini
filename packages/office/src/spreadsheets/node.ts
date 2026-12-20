import { OfficeError } from '../core/errors.js';
import { checkCoordinates } from './limits.js';
import type { SheetCodec, SheetEdit } from './ports.js';
import { encodeResult, exportCsv, readCsv, saveCsv } from './csv.js';
import { exportXlsx, readXlsx, saveXlsx } from './xlsx.js';
import { numberFormats } from './workbook.js';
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

export function createNodeSheetCodec(_input: Record<string, never> = {}): SheetCodec {
  return {
    open: input => codecOperation(async () => input.format === 'csv' ? [readCsv(input)] : readXlsx(input),
      `Could not read the ${input.format.toUpperCase()} spreadsheet.`, 'bad-format'),
    save: input => codecOperation(async () => {
      for (const edit of input.edits) validateEdit(edit);
      if (!input.edits.length) return input.bytes;
      return input.format === 'csv' ? saveCsv(input) : saveXlsx(input);
    }, `Could not save a copy of the ${input.format.toUpperCase()} spreadsheet.`, 'io-failed'),
    result: encodeResult,
  };
}

export const encodeWorkbook: NonNullable<WorkbookAdapters['encode']> = ({ content, format, sheet, original }) =>
  codecOperation(async () => {
    if (format === 'csv') return { bytes: exportCsv(worksheet(content, sheet)), mime: 'text/csv' };
    return { bytes: await exportXlsx(content.workbook.worksheets, original, numberFormats(content.workbook)),
      mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
  }, `Could not export the spreadsheet as ${format.toUpperCase()}.`, 'io-failed');
