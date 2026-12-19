import Papa, { type ParseStepResult, type Parser } from 'papaparse';
import { FileProcessingError, type CsvDelimiter, type FileContent, type FileReadLimits, type FileReadRefusal } from './contracts.js';
import { requireWithin } from './limits.js';
import { jsonByteLength } from './content.js';

type CsvContent = Extract<FileContent, { kind: 'csv' }>;
type CsvPage = { header?: string[]; rows: string[][]; index: number; bytes: number; hasNext: boolean; position: number; malformedAt?: number; error?: FileProcessingError };

export const csvDelimiters = [',', ';', '\t', '|'] as const satisfies readonly CsvDelimiter[];

export function isCsvDelimiter(value: unknown): value is CsvDelimiter {
  return csvDelimiters.some(delimiter => delimiter === value);
}

const lineEndings = new Set(['\r\n', '\n', '\r']);

function* csvSeparatorCounts(text: string): Generator<number[]> {
  let counts = [0, 0, 0, 0];
  let nonEmpty = false;
  // Consume quoted fields as one token, including escaped quotes and embedded line breaks.
  const tokens = /(?<![^,;|\t\r\n])"(?:[^"]|"")*(?:"|$)|\r\n|[\r\n,;|\t]|[^"\r\n,;|\t]+|"/g;
  for (const [token] of text.replace(/^\uFEFF/, '').matchAll(tokens)) {
    if (lineEndings.has(token)) {
      // Blank lines provide no evidence about the table's width.
      if (nonEmpty) yield counts;
      counts = [0, 0, 0, 0];
      nonEmpty = false;
      continue;
    }
    const index = csvDelimiters.findIndex(delimiter => delimiter === token);
    if (index !== -1) counts[index] = (counts[index] ?? 0) + 1;
    nonEmpty ||= index !== -1 || token.trim() !== '';
  }
  if (nonEmpty) yield counts;
}

export function detectCsvDelimiter(text: string): CsvDelimiter {
  const rows: number[][] = [];
  for (const counts of csvSeparatorCounts(text)) {
    rows.push(counts);
    // Match the dialect from the beginning without scanning a large CSV twice.
    if (rows.length === 5) break;
  }
  let best: CsvDelimiter = ',';
  let bestScore = 0;
  for (const [index, delimiter] of csvDelimiters.entries()) {
    const widths = rows.map(row => row[index] ?? 0);
    const width = widths.find(count => count > 0) ?? 0;
    // Prefer recurring positive widths. One sampled row can still identify a header-only file.
    const score = widths.filter(count => count > 0 && count === width).length;
    if (score <= bestScore) continue;
    best = delimiter;
    bestScore = score;
  }
  return best;
}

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
    page.malformedAt = page.position;
    parser.abort();
    return;
  }
  page.position = result.meta.cursor;
  // Match Papa's empty-row rule while tracking the input position through skipped records.
  if (result.data.length === 1 && result.data[0] === '') return;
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

export function pageCsv(
  { text, offset, limits, delimiter }: { text: string; offset: number; limits: FileReadLimits; delimiter: CsvDelimiter },
): CsvContent | FileReadRefusal {
  // Stream logical records, not newline fragments. Look ahead only one row to tell whether to page.
  const page: CsvPage = { rows: [], index: 0, bytes: 0, hasNext: false, position: 0 };
  Papa.parse<string[]>(text, { delimiter,
    step: (result, parser) => recordCsvRow({ result, parser, page, offset, limits }) });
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
