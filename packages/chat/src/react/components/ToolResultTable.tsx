
type Cell = string | number | boolean | null;
type RecordRow = Record<string, Cell>;
type Row = RecordRow | Cell[];
type TableData = { columns: string[]; rows: Row[] };
type ResultTable = TableData & { wrapped: boolean; partial: boolean };

function isCell(value: unknown): value is Cell {
  return value === null || ['string', 'number', 'boolean'].includes(typeof value);
}

function isRecordRow(value: unknown): value is RecordRow {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  return Object.values(value).every(isCell);
}

function columnNames(value: unknown): string[] {
  return Array.isArray(value) && value.every((column) => typeof column === 'string') ? value : [];
}

function isPositionalRow(value: unknown, width: number): value is Cell[] {
  return Array.isArray(value) && value.length === width && value.every(isCell);
}

function tableData(value: unknown, columns: string[] = []): TableData | undefined {
  if (!Array.isArray(value)) return undefined;
  // Worksheet queries carry positional cells and may repeat a column label. Keep the
  // declared order and match cells by position so repeated labels do not collapse.
  if (columns.length > 0 && value.every((row) => isPositionalRow(row, columns.length))) {
    return { columns, rows: value as Cell[][] };
  }
  if (value.length === 0 || !value.every(isRecordRow)) return undefined;
  const keys = [...new Set([...columns, ...value.flatMap((row) => Object.keys(row))])];
  return keys.length > 0 ? { columns: keys, rows: value } : undefined;
}

/** Text that only looks like JSON stays with the text renderer. */
function parsedJson(text: string): unknown {
  try { return JSON.parse(text); } catch { return null; }
}

function readTable(text: string): ResultTable | undefined {
  // Both bare records and paginated query results can carry rows.
  if (!/^[{\[]/u.test(text.trimStart())) return undefined;
  const value = parsedJson(text);
  if (Array.isArray(value)) {
    const data = tableData(value);
    return data && { ...data, wrapped: false, partial: false };
  }
  const envelope = value as { rows?: unknown; columns?: unknown; truncated?: unknown; nextOffset?: unknown } | null;
  const data = tableData(envelope?.rows, columnNames(envelope?.columns));
  return data && { ...data, wrapped: true, partial: envelope?.truncated === true || typeof envelope?.nextOffset === 'number' };
}

function rowCell(row: Row, column: string, position: number): Cell | undefined {
  if (Array.isArray(row)) return row[position];
  return Object.hasOwn(row, column) ? row[column] : undefined;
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
  const lines = rows.map((row) => columns.map((column, position) => csvField(rowCell(row, column, position))).join(','));
  const url = URL.createObjectURL(new Blob([[header, ...lines].join('\r\n') + '\r\n'], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'tool-result.csv';
  link.click();
  // Let the browser resolve the download before releasing the object URL.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** `text` is the redacted JSON to parse; `readableText` is the same result as the person reads it. */
export function ToolResultTable({ text, readableText, downloadLabel, partialDownloadLabel, previewLabel, detailsLabel }: {
  text: string; readableText: string; downloadLabel: string; partialDownloadLabel: string; previewLabel: string; detailsLabel: string;
}) {
  const result = readTable(text);
  if (!result) return <pre className="op-output">{readableText}</pre>;
  const { rows, columns, wrapped, partial } = result;
  return (
    <div className="op-output">
      <div style={{ overflowX: 'auto' }}>
        <table className="jini-ui-data-table">
          {rows.length > 50 ? <caption>{previewLabel}</caption> : null}
          <thead><tr>{columns.map((column, position) => <th key={position} scope="col">{column}</th>)}</tr></thead>
          <tbody>
            {rows.slice(0, 50).map((row, index) => (
              <tr key={index}>{columns.map((column, position) => <td key={position}>{cellText(rowCell(row, column, position))}</td>)}</tr>
            ))}
          </tbody>
        </table>
      </div>
      <button type="button" onClick={() => downloadRows(columns, rows)}>{partial ? partialDownloadLabel : downloadLabel}</button>
      {/* Wrapped results can include counts, cursors, and other details beyond the rows. */}
      {wrapped ? <details><summary>{detailsLabel}</summary><pre>{readableText}</pre></details> : null}
    </div>
  );
}
