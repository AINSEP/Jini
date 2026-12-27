import { OfficeError } from '../core/errors.js';
import { checkCoordinates, checkLimit, checkWorksheets } from './limits.js';
import type { SheetCodec, SheetEdit, Worksheet } from './ports.js';
import { encodeResult, exportCsv, readCsv, saveCsv } from './csv.js';
import { exportXlsx, importXlsx, readXlsx, saveXlsx, type WorkbookFileProcessor } from './xlsx.js';
import { checkXlsxBudget } from './xlsx-budget.js';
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
    open: input => codecOperation(async () => {
      if (input.format === 'xlsx') return readXlsx(input, processor.readXlsx);
      const limits = input.limits ?? {};
      checkLimit(limits, 'fileBytes', input.bytes.byteLength);
      const worksheets = [readCsv(input, processor.detectCsvDelimiter)];
      checkWorksheets(limits, worksheets);
      return worksheets;
    }, `Could not read the ${input.format.toUpperCase()} spreadsheet.`, 'bad-format'),
    save: input => codecOperation(() => saveCopy(input, processor),
      `Could not save a copy of the ${input.format.toUpperCase()} spreadsheet.`, 'io-failed'),
    result: encodeResult,
  };
}

async function saveCopy(input: Parameters<SheetCodec['save']>[0], processor: WorkbookFileProcessor) {
  for (const edit of input.edits) validateEdit(edit);
  const limits = input.limits ?? {};
  checkLimit(limits, 'fileBytes', input.bytes.byteLength);
  if (input.format === 'csv') {
    checkLimit(limits, 'tabs', 1);
    const bytes = input.edits.length ? saveCsv(input, processor.detectCsvDelimiter) : input.bytes;
    checkLimit(limits, 'fileBytes', bytes.byteLength);
    return bytes;
  }
  // Validate the source before opening it for writes. Sheet count does not change in a file copy.
  if (limits.tabs !== undefined) await readXlsx(input, processor.readXlsx);
  else await checkXlsxBudget(input.bytes, limits);
  if (!input.edits.length) return input.bytes;
  const bytes = await saveXlsx(input);
  await checkXlsxBudget(bytes, limits);
  return bytes;
}

function sameCells(first: Worksheet, second: Worksheet | undefined) {
  if (!second || first.name !== second.name || first.cells.length !== second.cells.length) return false;
  return first.cells.every(({ row, column, value, formula }, index) => {
    const cell = second.cells[index];
    return cell?.row === row && cell.column === column && cell.value === value && cell.formula === formula;
  });
}

async function unchangedGridlessImport(
  workbook: Parameters<NonNullable<WorkbookAdapters['encode']>>[0]['content']['workbook'],
  original: Uint8Array,
  read: WorkbookFileProcessor['readXlsx'],
) {
  if (workbook.grid || !workbook.xlsxStylesOmitted) return false;
  const tabs = await readXlsx({ bytes: original }, read);
  return tabs.length === workbook.worksheets.length && tabs.every((tab, index) => sameCells(tab, workbook.worksheets[index]));
}

const xlsxMime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export const encodeWorkbook = (processor: WorkbookFileProcessor): NonNullable<WorkbookAdapters['encode']> =>
  ({ content, format, sheet, original }) =>
  codecOperation(async () => {
    if (format === 'csv') return { bytes: exportCsv(worksheet(content, sheet)), mime: 'text/csv' };
    // Returning an unchanged values-only import as-is keeps layout parts the writer cannot reproduce.
    if (original && !content.charts.length && await unchangedGridlessImport(content.workbook, original, processor.readXlsx)) {
      return { bytes: original, mime: xlsxMime };
    }
    const bytes = await exportXlsx(content.workbook.worksheets, processor.writeXlsx, original, numberFormats(content.workbook), workbookGrid(content.workbook.grid));
    return { bytes: await addXlsxCharts(bytes, content.charts, content.workbook.worksheets),
      mime: xlsxMime };
  }, `Could not export the spreadsheet as ${format.toUpperCase()}.`, 'io-failed');
