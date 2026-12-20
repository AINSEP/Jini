import type { WorkBook, WorkSheet } from "@e965/xlsx";
import type { WorksheetSelection } from "./loaded-table.js";
import { fail, type Limits, type Result } from "./types.js";

function xlsMatrix(sheet: WorkSheet, range: ReturnType<typeof import("@e965/xlsx")["utils"]["decode_range"]>): string[][] {
  // As in XLSX, row one supplies headers and empty body rows are skipped.
  const matrix: string[][] = [];
  const dense = sheet["!data"] ?? [];
  for (let index = 0; index <= range.e.r; index++) {
    const cells = dense[index];
    if (index > 0 && !cells?.some(cell => cell && cell.t !== "z")) continue;
    matrix.push(Array.from({ length: range.e.c + 1 }, (_, column) => {
      const value: unknown = cells?.[column]?.v;
      return value instanceof Date ? value.toISOString() : String(value ?? "");
    }));
  }
  return matrix;
}

function selectSheet(book: WorkBook, sheetName?: string): Result<WorksheetSelection> {
  const sheet = sheetName ?? book.SheetNames[0];
  if (sheet === undefined || !book.SheetNames.includes(sheet)) {
    return fail({ code: "no_sheet", message: "Choose an available worksheet from this workbook." });
  }
  return { ok: true, value: { sheet, sheets: book.SheetNames } };
}

export async function xlsRows(bytes: Buffer, limits: Limits, requestedSheet?: string): Promise<Result<{ matrix: string[][]; selection: WorksheetSelection }>> {
  // The compound document signature identifies BIFF workbooks before loading the optional parser.
  if (!bytes.subarray(0, 4).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0]))) {
    return fail({ code: "bad_file", message: "The XLS attachment is missing its workbook signature." });
  }
  const api = await import("@e965/xlsx").catch(() => undefined);
  if (!api) return fail({ code: "xls_unavailable", message: "Install the optional @e965/xlsx peer in the connector runtime to open XLS files." });
  const listed = api.read(bytes, { bookSheets: true });
  const selection = selectSheet(listed, requestedSheet);
  if (!selection.ok) return selection;
  const book = api.read(bytes, { sheets: [selection.value.sheet], dense: true, cellDates: true, cellFormula: false, cellText: false });
  const sheet = book.Sheets[selection.value.sheet];
  // Empty worksheets have no used cell range.
  if (!sheet?.["!ref"]) return fail({ code: "empty", message: "The file needs a header row and at least one data row." });
  const range = api.utils.decode_range(sheet["!ref"]);
  if (range.e.r >= limits.maxRows + 1) return fail({ code: "too_many_rows", message: "The worksheet has too many rows." });
  if (range.e.c >= limits.maxColumns) return fail({ code: "too_many_columns", message: "The worksheet has too many columns." });
  return { ok: true, value: { matrix: xlsMatrix(sheet, range), selection: selection.value } };
}
