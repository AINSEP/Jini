/** Vanilla fallback using the existing native table classes and numeric-column decision owner. */
import {
  getNumericColumnKeys, numericColumnFractionDigits, tableCellDisplay, tableTotalsCells, type TableCellDisplay,
} from '../interactive-ui/table-data.js';
import { ensureDataTableStyles } from '../interactive-ui/table-styles.js';
import { formatChartColumn, type ChartSpec, type ChartTheme, type ChartValue } from '@jini-ai/core/contracts/charts';

/** Apply only chart tokens; a provider cannot use theme input to style unrelated host chrome. */
export function applyChartTheme(
  { element, theme }: { element: HTMLElement; theme: ChartTheme }, _options: Record<string, never> = {},
): void {
  for (const key of Array.from(element.style)) if (key.startsWith('--jini-chart-')) element.style.removeProperty(key);
  for (const [key, value] of Object.entries(theme.tokens ?? {})) {
    if (/^--jini-chart-[a-z0-9-]+$/.test(key)) element.style.setProperty(key, value);
  }
  element.dataset.chartTheme = theme.mode;
  element.classList.toggle('dark', theme.mode === 'dark');
}

/** One body or totals cell: numbers stay bare (right-aligned, never cut off); text sits in the
 * truncating span and keeps its full value in `title`. */
function fillCell(
  { cell, display, numeric }: { cell: HTMLTableCellElement; display: TableCellDisplay; numeric: boolean },
  _options: Record<string, never> = {},
): void {
  cell.dataset.numeric = String(numeric);
  if (numeric) { cell.textContent = display.text; return; }
  const text = cell.ownerDocument.createElement('span');
  text.className = 'jini-ui-data-table-cell-text'; text.textContent = display.text;
  if (display.title !== undefined) cell.title = display.title;
  cell.replaceChildren(text);
}

/** Category first (named by the x-axis label), then series (with their labels), then any other key the rows carry, each once. */
function chartTableColumns({ spec }: { spec: ChartSpec }, _options: Record<string, never> = {}): { key: string; label: string }[] {
  const keys = [...new Set([
    ...(spec.categoryKey ? [spec.categoryKey] : []), ...spec.series.map(({ key }) => key), ...spec.data.flatMap(Object.keys),
  ])];
  const axisLabel = (key: string) => (key === spec.categoryKey ? spec.axes?.x?.label : undefined);
  return keys.map((key) => ({ key, label: spec.series.find((series) => series.key === key)?.label ?? axisLabel(key) ?? key }));
}

/** The bold totals row in a tfoot; its first cell is the row header. */
function appendTotalsRow(
  { table, cells }: { table: HTMLTableElement; cells: ReturnType<typeof tableTotalsCells> },
  _options: Record<string, never> = {},
): void {
  const tr = table.createTFoot().insertRow(); tr.className = 'jini-ui-data-table-totals';
  cells.forEach(({ key: _key, numeric, ...display }, index) => {
    const cell = table.ownerDocument.createElement(index === 0 ? 'th' : 'td');
    if (index === 0) cell.scope = 'row';
    tr.append(cell); fillCell({ cell, display, numeric });
  });
}

/** Keep every row/key, including data from unsupported kinds. textContent supplies escaping;
 * never feed agent data to innerHTML. The table rules are injected next to the element (and are
 * the same rules @jini-ai/ui/interactive-ui.css carries), so the fallback never renders bare.
 * Typed numbers get thousands separators in the spec's locale; the category column is a label
 * (a year such as 2024 must not read "2,024"), so it is shown as written.
 */
export function renderChartTable(
  { element, spec }: { element: HTMLElement; spec: ChartSpec }, _options: Record<string, never> = {},
): void {
  const doc = element.ownerDocument;
  const locale = spec.format?.locale;
  const columns = chartTableColumns({ spec });
  const numeric = getNumericColumnKeys({ columns, rows: spec.data });
  const digits = numericColumnFractionDigits({ columns, rows: spec.data, totals: spec.totals, numericKeys: numeric });
  const displayOf = (key: string, value: ChartValue | undefined): TableCellDisplay => {
    const formatted = formatChartColumn({ spec, key, value });
    if (formatted !== undefined) return tableCellDisplay({ value: formatted, numeric: false });
    return key === spec.categoryKey
      ? tableCellDisplay({ value: typeof value === 'number' ? String(value) : value, numeric: numeric.has(key) })
      : tableCellDisplay({ value, numeric: numeric.has(key), locale, fractionDigits: digits.get(key) });
  };
  const scroll = doc.createElement('div'); scroll.className = 'jini-ui-data-table-scroll';
  const table = doc.createElement('table'); table.className = 'jini-ui-data-table';
  const caption = table.createCaption(); caption.textContent = spec.title ?? 'Chart data';
  const header = table.createTHead().insertRow();
  for (const { key, label } of columns) {
    const cell = doc.createElement('th'); cell.scope = 'col'; cell.textContent = label;
    cell.dataset.numeric = String(numeric.has(key)); header.append(cell);
  }
  const body = table.createTBody();
  for (const row of spec.data) {
    const tr = body.insertRow();
    for (const { key } of columns) fillCell({ cell: tr.insertCell(), display: displayOf(key, row[key]), numeric: numeric.has(key) });
  }
  if (spec.data.length === 0) {
    const cell = body.insertRow().insertCell(); cell.colSpan = Math.max(1, columns.length);
    cell.className = 'jini-ui-data-table-empty'; cell.textContent = 'No results.';
  }
  if (spec.totals && columns.length > 0) {
    const totals = spec.totals;
    const cells = tableTotalsCells({ columns, totals, numericKeys: numeric, locale, fractionDigits: digits });
    appendTotalsRow({ table, cells: cells.map((cell, index) => {
      const value = totals[cell.key];
      // Keep the row header when the totals record does not provide one.
      if (index === 0 && (value == null || value === '')) return cell;
      const formatted = formatChartColumn({ spec, key: cell.key, value });
      return formatted === undefined ? cell : { ...cell, ...tableCellDisplay({ value: formatted, numeric: cell.numeric }) };
    }) });
  }
  scroll.append(table); element.className = 'jini-ui-data-table-frame'; element.dataset.tableProvider = 'native';
  element.replaceChildren(scroll);
  ensureDataTableStyles({ node: element });
}
