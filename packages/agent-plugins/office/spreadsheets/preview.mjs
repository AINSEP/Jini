const columnIndex = letters => [...letters].reduce((index, letter) => index * 26 + letter.charCodeAt(0) - 64, 0) - 1;

/**
 * The first column of the range names the points and each further column is one series. A first row of
 * text above the numbers names the series instead of being plotted.
 */
function chartData(tab, range) {
  const empty = { rows: [], series: [] };
  if (!tab) return empty;
  const [start, end] = range.replaceAll('$', '').toUpperCase().split(':').map((entry) => /^([A-Z]+)(\d+)$/u.exec(entry));
  if (!start || !end) return empty;
  const left = columnIndex(start[1]);
  const columns = Array.from({ length: columnIndex(end[1]) - left }, (_, index) => left + 1 + index);
  if (!columns.length) return empty;
  const cells = new Map(tab.cells.map(({ row, column, value }) => [`${row}:${column}`, value]));
  const top = Number(start[2]) - 1;
  const bottom = Number(end[2]) - 1;
  const headed = bottom > top && columns.every(column => chartValue(cells.get(`${top}:${column}`)) === undefined);
  const first = headed ? top + 1 : top;
  const series = columns.map(column => String((headed ? cells.get(`${top}:${column}`) : undefined) ?? `Series ${column - left}`));
  const rows = Array.from({ length: bottom - first + 1 }, (_, index) => {
    const row = first + index;
    const name = String(cells.get(`${row}:${left}`) ?? `Row ${row + 1}`);
    const values = columns.map(column => chartValue(cells.get(`${row}:${column}`)));
    if (values.every(value => value === undefined)) return [];
    return [{ name, value: values[0] ?? 0, ...(columns.length > 1 && { values: values.map(value => value ?? null) }) }];
  }).flat();
  return { rows, series };
}

function chartValue(value) {
  if (typeof value === 'number') return value;
  if (typeof value !== 'string' || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/iu.test(value.trim())) return;
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

function node(document, tag, value) {
  const element = document.createElement(tag);
  element.textContent = String(value ?? '');
  return element;
}

function previewCells(document, tab, t) {
  if (!tab) return node(document, 'p', t('This spreadsheet has no worksheets.'));
  const columns = Math.min(tab.columns, 8);
  const rows = Math.min(tab.rows, 8);
  if (!columns || !rows) return node(document, 'p', t('This worksheet is empty.'));
  const preview = new Map(tab.cells.filter(({ row, column }) => row < rows && column < columns)
    .map(({ row, column, value, formula }) => [row * 8 + column, value ?? formula ?? '']));
  const table = document.createElement('table');
  table.setAttribute('aria-label', tab.name);
  const header = table.createTHead().insertRow();
  for (let column = 0; column < columns; column++) {
    const th = node(document, 'th', String.fromCharCode(65 + column));
    th.scope = 'col';
    header.append(th);
  }
  const body = table.createTBody();
  for (let row = 0; row < rows; row++) {
    const line = body.insertRow();
    for (let column = 0; column < columns; column++) line.append(node(document, 'td', preview.get(row * 8 + column)));
  }
  return table;
}

function chartCard(document, chart, worksheets, t, mountChart) {
  const figure = document.createElement('figure');
  figure.className = 'jini-office-spreadsheets__chart';
  figure.dataset.style = chart.style;
  figure.append(node(document, 'figcaption', chart.title));
  const worksheet = worksheets.find(({ name }) => name === chart.sheet);
  const { rows, series } = chartData(worksheet, chart.range);
  // The same numeric series is available to an injected chart and in a text fallback.
  if (rows.length && mountChart) {
    const dispose = mountChart({ container: figure, rows, style: chart.style, ...(series.length > 1 && { series }) });
    return { figure, dispose };
  }
  const data = rows.map(({ name, value, values }) => `${name}: ${values ? values.map(entry => entry ?? '–').join(', ') : value}`).join(' · ');
  figure.append(node(document, 'p', data || t('Enter numeric values in the second chart column.')));
  return { figure };
}

export function renderPreview({ preview, charts, snapshot, t, mountChart, showPreview }) {
  const document = preview.ownerDocument;
  const { worksheets } = snapshot.workbook;
  preview.replaceChildren(...(showPreview ? [previewCells(document, worksheets[0], t)] : []));
  const cards = snapshot.charts.map(chart => chartCard(document, chart, worksheets, t, mountChart));
  charts.replaceChildren(...cards.map(({ figure }) => figure));
  return () => cards.forEach(({ dispose }) => dispose?.());
}
