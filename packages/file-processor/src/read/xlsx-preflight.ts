import JSZip from 'jszip';
import { SaxesParser, type SaxesTagPlain } from 'saxes';
import { FileProcessingError, type FileReadLimits } from '../base/contracts.js';
import { requireWithin } from '../base/limits.js';
import { spreadsheetLimits } from '../base/spreadsheet.js';
import { guardOfficeArchive } from '../base/office-archive.js';

const maxRow = 1_048_576;
const maxColumn = 16_384;
const maxMergedRanges = 2_048;

function deny(message: string): never {
  throw new FileProcessingError({ code: 'denied', message });
}

function readCoordinate(ref: string | undefined): { row: number; column: number } {
  const parts = /^\$?([A-Z]{1,3})\$?([1-9]\d{0,6})$/u.exec(ref ?? '');
  if (!parts) deny('An Excel worksheet contains an invalid cell address.');
  const row = Number(parts[2]);
  let column = 0;
  for (const letter of parts[1]!) column = column * 26 + letter.charCodeAt(0) - 64;
  requireWithin({ count: row, max: maxRow, message: 'An Excel cell address exceeds the format row limit.' });
  requireWithin({ count: column, max: maxColumn, message: 'An Excel cell address exceeds the format column limit.' });
  return { row, column };
}

function inspectRow(ref: string | undefined): void {
  // ExcelJS uses the untrusted row index to size its worksheet's backing array.
  if (!ref || !/^[1-9]\d*$/u.test(ref)) deny('An Excel worksheet contains an invalid row address.');
  requireWithin({ count: Number(ref), max: maxRow, message: 'An Excel row address exceeds the format row limit.' });
}

function inspectColumns({ min, max }: Record<string, string>) {
  const first = Number(min);
  const last = Number(max);
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || first < 1 || first > last || last > maxColumn) {
    deny('An XLSX worksheet contains invalid column bounds.');
  }
}

function mergeSize(ref: string | undefined): number {
  const parts = ref?.split(':');
  if (parts?.length !== 2) deny('An Excel worksheet contains an invalid merged-cell range.');
  const start = readCoordinate(parts[0]);
  const end = readCoordinate(parts[1]);
  return (Math.abs(end.row - start.row) + 1) * (Math.abs(end.column - start.column) + 1);
}

function scanXml({ xml, parser, signal }: { xml: string; parser: SaxesParser; signal?: AbortSignal | undefined }): void {
  // Excel workbook and worksheet parts require no document type declarations.
  parser.on('doctype', () => deny('Excel workbook and worksheet XML must not declare a document type.'));
  parser.on('error', cause => {
    throw new FileProcessingError({ code: 'denied', message: 'The Excel workbook contains malformed worksheet or workbook XML.', cause });
  });
  for (let offset = 0; offset < xml.length; offset += 16 * 1024) {
    signal?.throwIfAborted();
    parser.write(xml.slice(offset, offset + 16 * 1024));
  }
  parser.close();
}

type SheetBudget = { cells: number; mergedCells: number };

function scanWorksheet(
  { xml, budget, signal, includeColumns }: { xml: string; budget: SheetBudget; signal?: AbortSignal | undefined; includeColumns: boolean },
): void {
  const parser = new SaxesParser();
  let mergedRanges = 0;
  parser.on('opentag', ({ name, attributes }: SaxesTagPlain) => {
    switch (name) {
      case 'col':
        // Column declarations are expanded by the layout reader, even when a sheet is empty.
        if (includeColumns) inspectColumns(attributes);
        break;
      case 'row':
        inspectRow(attributes.r);
        break;
      case 'c':
        readCoordinate(attributes.r);
        budget.cells++;
        requireWithin({ count: budget.cells, max: spreadsheetLimits.maxCells, message: 'The Excel worksheets contain too many cells.' });
        break;
      case 'mergeCell':
        // The paged display adapter materializes merge followers. Bound both allocation
        // and the number of pairwise overlap checks ExcelJS performs.
        // The typed reader uses the same bounded allocation to retain merge dimensions.
        mergedRanges++;
        requireWithin({ count: mergedRanges, max: maxMergedRanges, message: 'An Excel worksheet contains too many merged ranges.' });
        budget.mergedCells += mergeSize(attributes.ref);
        requireWithin({ count: budget.mergedCells, max: spreadsheetLimits.maxCells, message: 'The Excel worksheets contain too many merged cells.' });
        break;
    }
  });
  scanXml({ xml, parser, signal });
}

function removeDefinedNames({ xml, signal }: { xml: string; signal?: AbortSignal | undefined }): string {
  const parser = new SaxesParser();
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  let cursor = 0;
  parser.on('opentag', ({ name }) => {
    // ExcelJS expands defined names into per-cell objects, even for formulas it never evaluates.
    // Both adapters only expose cells and formula expressions, so omit this metadata before loading.
    if (name === 'definedNames') {
      if (depth === 0) start = xml.lastIndexOf('<', parser.position - 1);
      depth++;
    }
  });
  parser.on('closetag', ({ name }) => {
    if (name !== 'definedNames') return;
    depth--;
    if (depth === 0) {
      parts.push(xml.slice(cursor, start));
      cursor = parser.position;
    }
  });
  scanXml({ xml, parser, signal });
  return parts.length === 0 ? xml : parts.join('') + xml.slice(cursor);
}

/** Inspect the verified ZIP before ExcelJS can expand cell and range declarations. */
export async function preflightXlsxArchive(
  { bytes, limits, xlsxByteBudget, signal, includeColumns = false }: {
    bytes: Uint8Array; limits: FileReadLimits; xlsxByteBudget?: boolean | undefined; signal?: AbortSignal | undefined; includeColumns?: boolean | undefined;
  },
): Promise<Buffer> {
  // Reopen only the verified copy whose entries and expanded byte count the Office guard has bounded.
  const checked = await guardOfficeArchive({ bytes, limits, format: 'xlsx', xlsxByteBudget }, { signal });
  const archive = await JSZip.loadAsync(checked);
  const budget = { cells: 0, mergedCells: 0 };
  for (const entry of Object.values(archive.files)) {
    // Match the same worksheet-part path pattern ExcelJS uses, including unusual nested paths.
    if (!entry.dir && /xl\/worksheets\/sheet\d+\.xml/u.test(entry.name)) {
      scanWorksheet({ xml: await entry.async('string'), budget, signal, includeColumns });
    }
  }
  const workbook = archive.file('xl/workbook.xml');
  // The shared Office ZIP check already requires the workbook part.
  if (!workbook) deny('The xlsx archive is missing xl/workbook.xml.');
  const xml = await workbook.async('string');
  const stripped = removeDefinedNames({ xml, signal });
  if (stripped === xml) return checked;
  archive.file(workbook.name, stripped, { createFolders: false });
  return archive.generateAsync({ type: 'nodebuffer' });
}
