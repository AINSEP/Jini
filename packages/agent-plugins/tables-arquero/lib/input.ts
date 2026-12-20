import { createFileReader, type CsvDelimiter } from '@jini-ai/file-processor';
import { table } from 'arquero';
import { frameOf, type Frame } from '../../spreadsheets/lib/frame.js';
import { loadMatrix } from '../../spreadsheets/lib/loaded-table.js';
import { fail, type Cell, type Result } from '../../spreadsheets/lib/types.js';
import type { Limits } from './limits.js';

export interface InlineTable {
  columns: string[];
  rows: Cell[][];
}

export interface Source {
  jiniAttachmentId?: string;
  delimiter?: CsvDelimiter;
  table?: InlineTable;
}

function checkColumns(columns: readonly string[], limits: Limits): Result<true> {
  if (columns.length > limits.maxColumns || columns.some(column => column.length > limits.maxColumnChars)) {
    return fail({ code: 'too_many_columns', message: `Use at most ${limits.maxColumns} columns and ${limits.maxColumnChars} characters per header.` });
  }
  return { ok: true, value: true };
}

function maxBytesError(limits: Limits) {
  return fail({ code: 'too_large', message: `Table input exceeds ${limits.maxBytes} bytes.` });
}

function maxRowsError(limits: Limits) {
  return fail({ code: 'too_many_rows', message: `Table input exceeds ${limits.maxRows} data rows.` });
}

function attachmentBytes(id: string, metadata: unknown, limits: Limits): Result<Buffer> {
  const file = metadata as { id?: unknown; base64?: unknown } | undefined;
  // Only matching trusted federation metadata may supply bytes. Never open an argument as a path.
  if (file?.id !== id || typeof file.base64 !== 'string') {
    return fail({ code: 'attachment_unavailable', message: 'Select a CSV attachment granted to this run.' });
  }
  // Reject oversized base64 before allocating the decoded buffer.
  if (file.base64.length > Math.ceil(limits.maxBytes / 3) * 4) return maxBytesError(limits);
  const bytes = Buffer.from(file.base64, 'base64');
  return bytes.length > limits.maxBytes ? maxBytesError(limits) : { ok: true, value: bytes };
}

function csvFrame(header: readonly string[], body: readonly (readonly string[])[], limits: Limits): Result<Frame> {
  const checked = checkColumns(header, limits);
  if (!checked.ok) return checked;
  // Reject ragged records so cells cannot be silently dropped or shifted.
  if (body.some(row => row.length !== header.length)) {
    return fail({ code: 'bad_csv', message: 'Every CSV record must have the same number of fields as the header.' });
  }
  // The shared matrix loader expects a body. Keep a valid header-only table usable as an empty result.
  if (header.length > 0 && body.length === 0) {
    return inlineFrame({ columns: [...header], rows: [] });
  }
  const loaded = loadMatrix({
    name: 'csv', matrix: [[...header], ...body.map(row => [...row])],
    limits: { ...limits, maxTables: 1, resultRows: limits.outputRows },
  });
  return loaded.ok ? { ok: true, value: frameOf({ loaded: loaded.value }) } : loaded;
}

export async function loadCsv(id: string, delimiter: CsvDelimiter | undefined, metadata: unknown, limits: Limits): Promise<Result<Frame>> {
  const bytes = attachmentBytes(id, metadata, limits);
  if (!bytes.ok) return bytes;
  const reader = createFileReader({ roots: {} }, {
    cellMode: 'raw',
    csv: { blankRecords: 'skip' },
    // JSON escaping can expand one input byte into six output bytes. This is an internal parse budget.
    limits: { maxRows: limits.maxRows, maxColumns: limits.maxColumns, maxInputBytes: limits.maxBytes,
      maxOutputBytes: 8 * limits.maxBytes + 1024 },
  });
  const result = await reader.read({ attachmentId: id, ...(delimiter === undefined ? {} : { delimiter }) }, {
    attachments: { resolveAttachment: () => ({ bytes: bytes.value, name: 'attachment.csv', mime: 'text/csv' }) },
  });
  if (!result.ok) return fail({ code: result.code === 'too_large' ? 'too_large' : 'bad_csv', message: result.message });
  if (result.content.kind !== 'csv') return fail({ code: 'bad_csv', message: 'The attachment must contain delimited text.' });
  // The parser looks one logical record ahead and reports a cursor instead of returning extra rows.
  if (result.content.nextCursor !== undefined) return maxRowsError(limits);
  return csvFrame(result.content.header, result.content.rows, limits);
}

function columnType(values: Cell[]): 'number' | 'text' {
  const present = values.filter(value => value !== null);
  return present.length > 0 && present.every(value => typeof value === 'number') ? 'number' : 'text';
}

function inlineFrame({ columns: names, rows }: InlineTable): Result<Frame> {
  // A stable mapping is necessary for both object-free results and Arquero expressions.
  if (new Set(names.map(name => name.toLowerCase())).size !== names.length || names.some(name => !name.trim())) {
    return fail({ code: 'bad_columns', message: 'Column names must be nonempty and unique, ignoring case.' });
  }
  const data: Record<string, Cell[]> = {};
  const columns = names.map((name, index) => {
    const id = 'c' + index;
    const values = rows.map(row => row[index] ?? null);
    const type = columnType(values);
    data[id] = values.map(value => type === 'text' && typeof value === 'number' ? String(value) : value);
    return { name, id, type };
  });
  return { ok: true, value: { columns, data, rowCount: table(data).numRows(), nextId: columns.length } };
}

export function loadInline(input: InlineTable, limits: Limits): Result<Frame> {
  const columns = checkColumns(input.columns, limits);
  if (!columns.ok) return columns;
  if (input.rows.length > limits.maxRows) return maxRowsError(limits);
  // Verify table shape before transposing into column vectors.
  if (input.rows.some(row => row.length !== input.columns.length)) {
    return fail({ code: 'bad_table', message: 'Every inline row must match the number of columns.' });
  }
  return inlineFrame(input);
}
