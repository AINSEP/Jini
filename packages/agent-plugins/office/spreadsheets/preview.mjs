function chartData(tab, range) {
  if (!tab) return [];
  const entries = range.replaceAll('$', '').toUpperCase().split(':').map((entry) => /^([A-Z]+)(\d+)$/u.exec(entry));
  const start = entries[0];
  const end = entries[1];
  if (!start || !end) return [];
  const left = [...start[1]].reduce((index, letter) => index * 26 + letter.charCodeAt(0) - 64, 0) - 1;
  const values = new Map(tab.cells.filter(({ column }) => column === left + 1).map(({ row, value }) => [row, value]));
  const names = new Map(tab.cells.filter(({ column }) => column === left).map(({ row, value }) => [row, value]));
  return Array.from({ length: Number(end[2]) - Number(start[2]) + 1 }, (_, index) => {
    const row = Number(start[2]) + index - 1;
    const name = String(names.get(row) ?? `Row ${row + 1}`);
    const value = chartValue(values.get(row));
    return value === undefined ? [] : [{ name, value }];
  }).flat();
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
  const rows = chartData(worksheet, chart.range);
  // The same numeric series is available to an injected chart and in a text fallback.
  if (rows.length && mountChart) {
    const dispose = mountChart({ container: figure, rows, style: chart.style });
    return { figure, dispose };
  }
  const data = rows.map(({ name, value }) => `${name}: ${value}`).join(' · ');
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
