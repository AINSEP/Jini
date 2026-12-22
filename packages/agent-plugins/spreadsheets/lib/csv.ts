import { isUtf8 } from "node:buffer";
import { setImmediate } from "node:timers/promises";
import { detectUnicodeEncoding } from "@jini-ai/core/text";
import { detectCsvDelimiter } from "@jini-ai/file-processor/csv-dialect";
import type { Result } from "./types.js";
import { fail } from "./types.js";

interface RowState { row: string[]; cell: string; quoted: boolean; closed: boolean }

function finishCell(state: RowState) {
  state.row.push(state.cell);
  state.cell = "";
  state.closed = false;
}

function readQuoted(state: RowState, text: string, at: number): number {
  const char = text[at]!;
  // A doubled quote represents one literal quote inside a quoted field.
  if (char !== '"') state.cell += char;
  else if (text[at + 1] === '"') {
    state.cell += '"';
    return at + 1;
  } else {
    state.quoted = false;
    state.closed = true;
  }
  return at;
}

function finishRow(state: RowState, emit: (row: string[]) => void) {
  finishCell(state);
  // Physical blank lines are ignored; a row of delimiters still defines cells.
  if (state.row.length > 1 || state.row[0] !== "") emit(state.row);
  state.row = [];
}

function advance(state: RowState, emit: (row: string[]) => void, text: string, at: number, delimiter: string): number {
  const char = text[at]!;
  if (state.quoted) return readQuoted(state, text, at);
  if (char === '"' && state.cell === "") state.quoted = true;
  else if (char === delimiter) finishCell(state);
  else if (char === "\n" || char === "\r") {
    finishRow(state, emit);
    // Consume CRLF together to preserve the row limit.
    if (char === "\r" && text[at + 1] === "\n") return at + 1;
  } else state.cell += char;
  return at;
}

const chunkBytes = 64 * 1024;

function* decodeChunks(bytes: Buffer, decoder: TextDecoder): Generator<string> {
  for (let start = 0; start < bytes.length; start += chunkBytes) {
    yield decoder.decode(bytes.subarray(start, start + chunkBytes), { stream: true });
  }
  yield decoder.decode();
}

type DelimitedInput = { bytes: Buffer; name?: string; maxRows: number; maxColumns: number; emit: (row: string[]) => void };

export async function parseDelimited(input: DelimitedInput): Promise<Result<number>> {
  const { bytes } = input;
  const unicode = detectUnicodeEncoding({ bytes });
  // Bytes that are neither marked UTF-16 nor valid UTF-8 come from older Windows exports.
  const decoder = new TextDecoder(unicode === "utf-8" && !isUtf8(bytes) ? "windows-1252" : unicode);
  // A TSV extension explicitly declares a tab. Other attachments use the shared dialect detector.
  const sample = decoder.decode(bytes.subarray(0, chunkBytes));
  const delimiter = input.name && /\.tsv$/i.test(input.name) ? "\t" : detectCsvDelimiter(sample);
  const state: RowState = { row: [], cell: "", quoted: false, closed: false };
  let count = 0;
  const emit = (row: string[]) => {
    count++;
    // Allow one header in addition to the data rows.
    if (count <= input.maxRows + 1) input.emit(row);
  };
  let pending = "";
  for (const chunk of decodeChunks(bytes, decoder)) {
    // Leave one character for CRLF and escaped-quote lookahead across chunk boundaries.
    const parsed = parseChunk(state, emit, pending + chunk, delimiter, input.maxColumns, 1);
    if (!parsed.ok) return parsed;
    pending = parsed.value;
    if (count > input.maxRows + 1) return tooManyRows(input.maxRows);
    await setImmediate();
  }
  const finished = finishInput(state, emit, parseChunk(state, emit, pending, delimiter, input.maxColumns, 0));
  if (!finished.ok) return finished;
  return count > input.maxRows + 1 ? tooManyRows(input.maxRows) : { ok: true, value: count };
}

function finishInput(state: RowState, emit: DelimitedInput["emit"], tail: Result<string>): Result<undefined> {
  if (!tail.ok) return tail;
  // EOF inside a quoted record cannot be recovered as a complete row.
  if (state.quoted) return fail({ code: "bad_csv", message: "The file ends inside a quoted field." });
  finishRow(state, emit);
  return { ok: true, value: undefined };
}

function tooManyRows(maxRows: number) {
  return fail({ code: "too_many_rows", message: "The file has more than " + maxRows + " rows." });
}

function parseChunk(state: RowState, emit: DelimitedInput["emit"], text: string, delimiter: string, maxColumns: number, lookahead: number): Result<string> {
  const end = text.length - lookahead;
  const separators = /["\r\n,;|\t]/g;
  let at = 0;
  while (at < end) {
    // A closing quote must end the field. Accepting other characters corrupts the cell.
    if (state.closed && ![delimiter, "\r", "\n"].includes(text[at]!)) {
      return fail({ code: "bad_csv", message: "A quoted field must end at a delimiter or record boundary." });
    }
    const stop = plainRunEnd(state, text, at, end, separators);
    if (stop > at) {
      state.cell += text.slice(at, stop);
      at = stop;
      continue;
    }
    at = advance(state, emit, text, at, delimiter) + 1;
    // A delimiter starts another field. Reject excessive width before storing more cells.
    if (state.row.length >= maxColumns) {
      return fail({ code: "too_many_columns", message: "A CSV record has more than " + maxColumns + " columns." });
    }
  }
  return { ok: true, value: text.slice(at) };
}

function plainRunEnd(state: RowState, text: string, at: number, end: number, separators: RegExp): number {
  if (state.quoted) {
    const quote = text.indexOf('"', at);
    return quote < 0 ? end : Math.min(quote, end);
  }
  separators.lastIndex = at;
  return Math.min(separators.exec(text)?.index ?? end, end);
}
