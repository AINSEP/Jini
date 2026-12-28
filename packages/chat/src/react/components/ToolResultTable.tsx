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

function readRows(text: string): Row[] | undefined {
  // Keep ordinary prose and non-tabular JSON in the existing text renderer.
  if (!text.trimStart().startsWith('[')) return undefined;
  const value: unknown = orFallbackSync({ work: () => JSON.parse(text), fallback: null, step: 'Read tool result rows' });
  return Array.isArray(value) && value.length > 0 && value.every(isRow) ? value : undefined;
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
export function ToolResultTable({ text, downloadLabel, previewLabel }: { text: string; downloadLabel: string; previewLabel: string }) {
  const rows = readRows(text);
  if (!rows) return <pre className="op-output">{text}</pre>;
  const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  // Preserve the original output when there are no cells or the table is too wide to read.
  if (columns.length === 0 || columns.length > 30) return <pre className="op-output">{text}</pre>;
  return (
    <div className="op-output">
      <div style={{ overflowX: 'auto' }}>
        <table>
          {rows.length > 50 ? <caption>{previewLabel}</caption> : null}
          <thead><tr>{columns.map((column) => <th key={column} scope="col">{column}</th>)}</tr></thead>
          <tbody>
            {rows.slice(0, 50).map((row, index) => (
              <tr key={index}>{columns.map((column) => <td key={column}>{cellText(Object.hasOwn(row, column) ? row[column] : undefined)}</td>)}</tr>
            ))}
          </tbody>
        </table>
      </div>
      <button type="button" onClick={() => downloadRows(columns, rows)}>{downloadLabel}</button>
    </div>
  );
}
