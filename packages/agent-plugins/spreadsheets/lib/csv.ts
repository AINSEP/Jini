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

function finishRow(state: RowState, rows: string[][]) {
  finishCell(state);
  // Physical blank lines are ignored; a row of delimiters still defines cells.
  if (state.row.length > 1 || state.row[0] !== "") rows.push(state.row);
  state.row = [];
}

function advance(state: RowState, rows: string[][], text: string, at: number, delimiter: string): number {
  const char = text[at]!;
  if (state.quoted) return readQuoted(state, text, at);
  if (char === '"' && state.cell === "") state.quoted = true;
  else if (char === delimiter) finishCell(state);
  else if (char === "\n" || char === "\r") {
    finishRow(state, rows);
    // Consume CRLF together to preserve the row limit.
    if (char === "\r" && text[at + 1] === "\n") return at + 1;
  } else state.cell += char;
  return at;
}

export function parseDelimited(required: { text: string; delimiter: string; maxRows: number; maxColumns: number }): Result<string[][]> {
  const { delimiter, maxRows, maxColumns } = required;
  const text = required.text.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  const state: RowState = { row: [], cell: "", quoted: false, closed: false };
  const tooMany = () => fail({ code: "too_many_rows", message: "The file has more than " + maxRows + " rows." });
  for (let i = 0; i < text.length; i++) {
    // A closing quote must end the field. Accepting other characters corrupts the cell.
    if (state.closed && ![delimiter, "\r", "\n"].includes(text[i]!)) {
      return fail({ code: "bad_csv", message: "A quoted field must end at a delimiter or record boundary." });
    }
    i = advance(state, rows, text, i, delimiter);
    // A delimiter starts another field. Reject excessive width before storing more cells.
    if (state.row.length >= maxColumns) {
      return fail({ code: "too_many_columns", message: "A CSV record has more than " + maxColumns + " columns." });
    }
    // Allow one header in addition to the data rows.
    if (rows.length > maxRows + 1) return tooMany();
  }
  if (state.quoted) return fail({ code: "bad_csv", message: "The file ends inside a quoted field." });
  finishRow(state, rows);
  return rows.length > maxRows + 1 ? tooMany() : { ok: true, value: rows };
}

export function detectDelimiter(required: { text: string; name?: string | undefined }): string {
  if (required.name && /\.tsv$/i.test(required.name)) return "\t";
  // Delimiters in quoted labels are field content.
  const header = required.text.slice(0, 4096).split(/\r?\n/, 1)[0]!.replace(/"(?:[^"]|"")*"/g, "");
  const counts = [",", "\t", ";"].map(d => ({ d, n: header.split(d).length - 1 }));
  return counts.sort((a, b) => b.n - a.n)[0]!.d;
}
