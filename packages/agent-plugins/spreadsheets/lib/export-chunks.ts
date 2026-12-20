import { randomUUID } from "node:crypto";
import { fail } from "./types.js";

export interface ExportFile { fileName: string; mediaType: string; data: string; rowCount: number }

const chunkChars = 48 * 1024;
const expiryMs = 5 * 60 * 1000;

/** Keep at most one pending download per connector. Each offset can be retried while the download is active. */
export function createExportDownload() {
  let download: { id: string; file: ExportFile; expires: number } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function clear() {
    clearTimeout(timer);
    download = undefined;
  }
  return {
    start(file: ExportFile) {
      clear();
      const id = randomUUID();
      download = { id, file, expires: Date.now() + expiryMs };
      timer = setTimeout(clear, expiryMs);
      timer.unref();
      return exportChunk(file, id, 0);
    },
    read(id: string, offset: number) {
      // The opaque ID prevents a concurrent download from reading bytes from a replacement file.
      if (download?.id !== id || download.expires <= Date.now()) {
        return fail({ code: "export_expired", message: "The download expired or was replaced. Start the export again." });
      }
      if (offset >= download.file.data.length) return fail({ code: "bad_input", message: "Pass the nextOffset returned for this download." });
      // Refresh on progress so a large download is not interrupted by its total transfer time.
      download.expires = Date.now() + expiryMs;
      timer?.refresh();
      return exportChunk(download.file, id, offset);
    },
  };
}

function exportChunk(file: ExportFile, exportId: string, offset: number) {
  let end = Math.min(file.data.length, offset + chunkChars);
  // The federation wrapper escapes the JSON text again. Leave room for its envelope.
  while (!fitsInlineResult(file.data.slice(offset, end))) end = offset + Math.floor((end - offset) / 2);
  // Do not split a surrogate pair across independently encoded chunks.
  const last = file.data.charCodeAt(end - 1);
  const next = file.data.charCodeAt(end);
  if (last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) end--;
  const data = file.data.slice(offset, end);
  return { ok: true as const, value: { fileName: file.fileName, mediaType: file.mediaType, rowCount: file.rowCount, ...(end < file.data.length ? { exportId, nextOffset: end } : {}), data } };
}

export function fitsInlineResult(data: string): boolean {
  return data.length <= chunkChars && Buffer.byteLength(JSON.stringify(JSON.stringify(data))) <= chunkChars;
}
