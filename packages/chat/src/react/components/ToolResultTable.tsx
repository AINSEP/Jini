import { orFallbackSync } from '@jini-ai/core/errors/idioms';

type Cell = string | number | boolean | null;
type Row = Record<string, Cell>;

function isCell(value: unknown): value is Cell {
  return value === null || ['string', 'number', 'boolean'].includes(typeof value);
}

function isRow(value: unknown): value is Row {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  return Object.values(value).every(isCell);
}

function rowArray(value: unknown): Row[] | undefined {
  return Array.isArray(value) && value.length > 0 && value.every(isRow) ? value : undefined;
}

function readRows(text: string): { rows: Row[]; wrapped: boolean; partial: boolean } | undefined {
  // Both bare records and paginated query results can carry rows.
  if (!/^[{\[]/u.test(text.trimStart())) return undefined;
  const value: unknown = orFallbackSync({ work: () => JSON.parse(text), fallback: null, step: 'Read tool result rows' });
  if (Array.isArray(value)) {
    const rows = rowArray(value);
    return rows && { rows, wrapped: false, partial: false };
  }
  const envelope = value as { rows?: unknown; truncated?: unknown; nextOffset?: unknown } | null;
  const rows = rowArray(envelope?.rows);
  return rows && { rows, wrapped: true, partial: envelope?.truncated === true || typeof envelope?.nextOffset === 'number' };
}

function cellText(value: Cell | undefined): string {
  return String(value ?? '');
}

function csvField(value: Cell | undefined): string {
  const text = cellText(value);
  // Spreadsheet applications can evaluate formula-like strings even inside quoted CSV fields.
  const safe = typeof value === 'string' && /^[\s\p{Cf}]*[=+\-@＝＋－＠\t\r\n]/u.test(text) ? "'" + text : text;
  return '"' + safe.replaceAll('"', '""') + '"';
}

function downloadRows(columns: string[], rows: Row[]): void {
  const header = columns.map(csvField).join(',');
  const lines = rows.map((row) => columns.map((column) => csvField(Object.hasOwn(row, column) ? row[column] : undefined)).join(','));
  const url = URL.createObjectURL(new Blob([[header, ...lines].join('\r\n') + '\r\n'], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'tool-result.csv';
  link.click();
  // Let the browser resolve the download before releasing the object URL.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Receives the same redacted text as the expanded tool output. */
export function ToolResultTable({ text, downloadLabel, partialDownloadLabel, previewLabel, detailsLabel }: {
  text: string; downloadLabel: string; partialDownloadLabel: string; previewLabel: string; detailsLabel: string;
}) {
  const result = readRows(text);
  if (!result) return <pre className="op-output">{text}</pre>;
  const { rows, wrapped, partial } = result;
  const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  // Preserve the original output when there are no cells to render.
  if (columns.length === 0) return <pre className="op-output">{text}</pre>;
  return (
    <div className="op-output">
      <div style={{ overflowX: 'auto' }}>
        <table className="jini-ui-data-table">
          {rows.length > 50 ? <caption>{previewLabel}</caption> : null}
          <thead><tr>{columns.map((column) => <th key={column} scope="col">{column}</th>)}</tr></thead>
          <tbody>
            {rows.slice(0, 50).map((row, index) => (
              <tr key={index}>{columns.map((column) => <td key={column}>{cellText(Object.hasOwn(row, column) ? row[column] : undefined)}</td>)}</tr>
            ))}
          </tbody>
        </table>
      </div>
      <button type="button" onClick={() => downloadRows(columns, rows)}>{partial ? partialDownloadLabel : downloadLabel}</button>
      {/* Wrapped results can include counts, cursors, and other details beyond the rows. */}
      {wrapped ? <details><summary>{detailsLabel}</summary><pre>{text}</pre></details> : null}
    </div>
  );
}
