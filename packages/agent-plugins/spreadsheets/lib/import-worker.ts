import { parentPort, workerData } from "node:worker_threads";
import { jsonRows, workbookRows } from "./formats.js";
import { frameOf } from "./frame.js";
import { loadMatrix, type WorksheetSelection } from "./loaded-table.js";
import type { SheetTable } from "./ports.js";
import { fail, type Limits, type Result } from "./types.js";
import { xlsRows } from "./xls.js";

export interface WorkerInput { bytes: Uint8Array; fileName: string; name: string; limits: Limits; sheet?: string | undefined }
export type WorkerTable = SheetTable & { selection?: WorksheetSelection };

function decodeText(bytes: Buffer): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    // Spreadsheet applications also export Windows-1252 delimited files.
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

async function parse(input: WorkerInput): Promise<Result<WorkerTable>> {
  const bytes = Buffer.from(input.bytes.buffer, input.bytes.byteOffset, input.bytes.byteLength);
  // JSON and the workbook readers materialize their documents, so run them outside the tool event loop.
  if (/\.json$/i.test(input.fileName)) {
    const parsed = jsonRows(decodeText(bytes).replace(/^\uFEFF/, ""), input.limits);
    if (!parsed.ok) return parsed;
    const loaded = loadMatrix({ ...input, matrix: parsed.value });
    return loaded.ok ? { ok: true, value: frameOf({ loaded: loaded.value }) } : loaded;
  }
  const read = /\.xls$/i.test(input.fileName) ? xlsRows : workbookRows;
  const parsed = await read(bytes, input.limits, input.sheet);
  if (!parsed.ok) return parsed;
  const loaded = loadMatrix({ ...input, matrix: parsed.value.matrix });
  return loaded.ok ? { ok: true, value: { ...frameOf({ loaded: loaded.value }), selection: parsed.value.selection } } : loaded;
}

void parse(workerData as WorkerInput).catch(() =>
  // Library exceptions may include excerpts of a private attachment.
  fail({ code: "bad_file", message: "The attachment could not be parsed as its declared format." }),
).then(result => parentPort!.postMessage(result));
