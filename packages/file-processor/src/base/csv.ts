import Papa, { type ParseStepResult, type Parser } from 'papaparse';
import { FileProcessingError, type FileContent, type FileReadLimits } from './contracts.js';
import { requireWithin } from './limits.js';
import { jsonByteLength } from './content.js';

type CsvContent = Extract<FileContent, { kind: 'csv' }>;
type CsvPage = { header?: string[]; rows: string[][]; index: number; bytes: number; hasNext: boolean; error?: FileProcessingError };

function appendRow(
  { row, page, parser, limits }: { row: string[]; page: CsvPage; parser: Parser; limits: FileReadLimits },
): void {
  const rowBytes = jsonByteLength(row) + 1;
  if (page.rows.length === limits.maxRows || page.bytes + rowBytes > limits.maxOutputBytes) {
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
  { result, parser, page, offset, limits }: {
    result: ParseStepResult<string[]>; parser: Parser; page: CsvPage; offset: number; limits: FileReadLimits;
  },
): void {
  if (result.errors.length) {
    page.error = new FileProcessingError({ code: 'denied', message: 'The CSV contains malformed quoted fields.' });
    parser.abort();
    return;
  }
  if (page.header === undefined) {
    page.header = result.data;
    // Reserve room for a safe-integer row cursor, JSON escaping, and the repeated header.
    const lastCursor = Math.min(Number.MAX_SAFE_INTEGER, offset + limits.maxRows);
    page.bytes = jsonByteLength({ kind: 'csv', header: page.header, rows: [], nextCursor: String(lastCursor) });
    return;
  }
  if (page.index++ < offset) return;
  appendRow({ row: result.data, page, parser, limits });
}

/** Text has no magic number. Infer comma tables only when two parsed records agree on a multi-column width. */
export function looksLikeCsv(text: string): boolean {
  const { data, errors } = Papa.parse<string[]>(text, { delimiter: ',', preview: 2, skipEmptyLines: true });
  const [header, sample] = data;
  if (errors.length || header === undefined || sample === undefined) return false;
  return header.length > 1 && header.length === sample.length;
}

export function pageCsv({ text, offset, limits }: { text: string; offset: number; limits: FileReadLimits }): CsvContent {
  // Stream logical records, not newline fragments. Look ahead only one row to tell whether to page.
  const page: CsvPage = { rows: [], index: 0, bytes: 0, hasNext: false };
  Papa.parse<string[]>(text, { delimiter: ',', skipEmptyLines: true,
    step: (result, parser) => recordCsvRow({ result, parser, page, offset, limits }) });
  if (page.error) throw page.error;
  const header = page.header ?? [];
  requireWithin({ count: header.length, max: limits.maxColumns, message: 'The CSV header has too many columns.' });
  return { kind: 'csv', header, rows: page.rows, ...(page.hasNext ? { nextCursor: String(offset + page.rows.length) } : {}) };
}
