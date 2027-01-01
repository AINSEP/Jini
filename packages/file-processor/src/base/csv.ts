import Papa, { type ParseStepResult, type Parser } from 'papaparse';
import { FileProcessingError, type CsvDelimiter, type FileContent, type FileExporter, type FileReadLimits, type FileReadRefusal } from './contracts.js';
import { requireWithin } from './limits.js';
import { jsonByteLength } from './content.js';
import { checkCellLengths, spreadsheetLimits, type SpreadsheetValue } from './spreadsheet.js';
import { writeBudget } from './write-budget.js';

export interface CsvReadOptions {
  /** Preserve physically empty records, or skip them while keeping quoted empty fields. */
  blankRecords: 'keep' | 'skip';
  /** Maximum UTF-8 source bytes per record, excluding its terminating newline. */
  maxRecordBytes?: number;
  /** Maximum UTF-16 code units per decoded field. */
  maxCellChars?: number;
}

type CsvContent = Extract<FileContent, { kind: 'csv' }>;
type CsvPage = { header?: string[]; rows: string[][]; index: number; bytes: number; hasNext: boolean; position: number; malformedAt?: number; error?: FileProcessingError };

export { csvDelimiters, detectCsvDelimiter, isCsvDelimiter } from './csv-dialect.js';

function appendRow(
  { row, page, parser, limits, offset }: { row: string[]; page: CsvPage; parser: Parser; limits: FileReadLimits; offset: number },
): void {
  const rowBytes = jsonByteLength(row) + Number(page.rows.length > 0);
  // Reserve the actual cursor for this candidate page without charging a comma on its first row.
  const cursorBytes = jsonByteLength({ nextCursor: String(offset + page.rows.length + 1) }) - 1;
  if (page.rows.length === limits.maxRows || page.bytes + rowBytes + cursorBytes > limits.maxOutputBytes) {
    if (page.rows.length === 0) {
      page.error = new FileProcessingError({ code: 'too_large', message: 'A single CSV row exceeds the output byte limit.' });
    }
    page.hasNext = true;
    parser.abort();
    return;
  }
  page.bytes += rowBytes;
  page.rows.push(row);
}

function recordCsvRow(
  { result, parser, page, offset, limits, keepBlank = false }: {
    result: ParseStepResult<string[]>; parser: Parser; page: CsvPage; offset: number; limits: FileReadLimits; keepBlank?: boolean;
  },
): void {
  if (result.errors.length) {
    page.malformedAt = page.position;
    parser.abort();
    return;
  }
  page.position = result.meta.cursor;
  // Match Papa's empty-row rule while tracking the input position through skipped records.
  // Explicit CsvReadOptions already decided which blank records to keep.
  if (!keepBlank && result.data.length === 1 && result.data[0] === '') return;
  if (page.header === undefined) {
    page.header = result.data;
    page.bytes = jsonByteLength({ kind: 'csv', header: page.header, rows: [] });
    return;
  }
  if (page.index++ < offset) return;
  appendRow({ row: result.data, page, parser, limits, offset });
}

/** Text has no magic number. Infer delimited tables only when two parsed records agree on a multi-column width. */
export function looksLikeCsv(text: string, delimiter: CsvDelimiter): boolean {
  const widths: number[] = [];
  // Papa's non-streaming preview counts blank records before filtering them out.
  Papa.parse<string[]>(text, { delimiter, skipEmptyLines: true, step: (result, parser) => {
    if (result.errors.length) {
      parser.abort();
      return;
    }
    widths.push(result.data.length);
    if (widths.length === 2) parser.abort();
  } });
  const [header, sample] = widths;
  return header !== undefined && header > 1 && header === sample;
}

function acceptCsvRecord(
  { source, newline, fields, options }: { source: string; newline: string; fields: string[]; options: CsvReadOptions },
): boolean {
  // Papa emits a zero-width record after a trailing separator. A physical blank consumes a newline.
  if (source.length === 0 || (options.blankRecords === 'skip' && source === newline)) return false;
  const record = source.endsWith(newline) ? source.slice(0, -newline.length) : source;
  requireWithin({ count: Buffer.byteLength(record), max: options.maxRecordBytes ?? Infinity, message: 'A CSV record exceeds the input byte limit.' });
  for (const field of fields) {
    requireWithin({ count: field.length, max: options.maxCellChars ?? Infinity, message: 'A CSV field exceeds the text length limit.' });
  }
  return true;
}

export function pageCsv(
  { text, offset, limits, delimiter, options }: {
    text: string; offset: number; limits: FileReadLimits; delimiter: CsvDelimiter; options?: CsvReadOptions | undefined;
  },
): CsvContent | FileReadRefusal {
  // Papa strips a leading BOM. Account for it before using its character cursors to bound source records.
  const sourceText = text.startsWith('\uFEFF') ? text.slice(1) : text;
  // Stream logical records, not newline fragments. Look ahead only one row to tell whether to page.
  const page: CsvPage = { rows: [], index: 0, bytes: 0, hasNext: false, position: 0 };
  let start = 0;
  Papa.parse<string[]>(text, { delimiter,
    step(result, parser) {
      // With explicit blank handling, source offsets distinguish an empty line from an empty quoted field.
      if (options !== undefined) {
        const { cursor, linebreak } = result.meta;
        const source = sourceText.slice(start, cursor);
        start = cursor;
        if (!acceptCsvRecord({ source, newline: linebreak, fields: result.data, options })) {
          page.position = cursor;
          return;
        }
      }
      recordCsvRow({ result, parser, page, offset, limits, keepBlank: options !== undefined });
    },
  });
  // Report the physical line where the malformed record starts, even after a multiline field.
  if (page.malformedAt !== undefined) {
    const line = text.slice(0, page.malformedAt).split(/\r\n|[\r\n]/).length;
    return { ok: false, code: 'denied', message: 'The CSV contains malformed quoted fields at line ' + line + ' (delimiter ' + JSON.stringify(delimiter) + ').' };
  }
  if (page.error) throw page.error;
  const header = page.header ?? [];
  requireWithin({ count: header.length, max: limits.maxColumns, message: 'The CSV header has too many columns.' });
  return { kind: 'csv', header, rows: page.rows, ...(page.hasNext ? { nextCursor: String(offset + page.rows.length) } : {}) };
}


const formulaPrefix = /^[\s\p{Cf}]*[=+\-@＝＋－＠\t\r\n]/u;

function csvRowInputBytes(row: readonly SpreadsheetValue[]): number {
  let bytes = 0;
  for (const value of row) {
    checkCellLengths({ value });
    // Refuse values that CSV formatting would silently coerce to missing or non-portable data.
    if (typeof value === 'number' && !Number.isFinite(value)) {
      throw new FileProcessingError({ code: 'denied', message: 'A CSV numeric cell must contain a finite number.' });
    }
    if (value instanceof Date && !Number.isFinite(value.getTime())) {
      throw new FileProcessingError({ code: 'denied', message: 'A CSV date cell must contain a valid date.' });
    }
    bytes += jsonByteLength(value);
  }
  return bytes;
}

/** CSV export always neutralizes formula-looking strings, including in the header row. */
export const csvExporter: FileExporter<readonly (readonly SpreadsheetValue[])[]> = {
  types: ['text/csv'],
  async write({ document, limits }, { signal } = {}) {
    signal?.throwIfAborted();
    const budget = writeBudget({ maxBlocks: spreadsheetLimits.maxCells, maxOutputBytes: spreadsheetLimits.maxOutputBytes, ...limits });
    requireWithin({ count: document.length, max: spreadsheetLimits.maxRows, message: 'The CSV exceeds the row limit.' });
    let cells = 0;
    let sourceBytes = 0;
    let outputBytes = 0;
    const records: string[] = [];
    for (const row of document) {
      signal?.throwIfAborted();
      requireWithin({ count: row.length, max: spreadsheetLimits.maxColumns, message: 'A CSV row exceeds the column limit.' });
      // An empty record still consumes work and contributes a record separator.
      cells += Math.max(1, row.length);
      requireWithin({ count: cells, max: budget.maxBlocks, message: 'The CSV contains too many cells or empty records.' });
      sourceBytes += csvRowInputBytes(row);
      requireWithin({ count: sourceBytes, max: budget.maxInputBytes, message: 'The CSV source cells exceed the input byte limit.' });
      const record = Papa.unparse([Array.from(row)], {
        escapeFormulae: formulaPrefix,
        // Keep other recognized delimiters inside the field when the reader infers the dialect.
        quotes: (value: unknown) => typeof value === 'string' && /[;|\t]/u.test(value),
      });
      outputBytes += Buffer.byteLength(record) + (records.length === 0 ? 0 : 2);
      requireWithin({ count: outputBytes, max: budget.maxOutputBytes, message: 'The encoded CSV exceeds the output byte limit.' });
      records.push(record);
    }
    return { mime: 'text/csv', bytes: new TextEncoder().encode(records.join('\r\n')) };
  },
};
