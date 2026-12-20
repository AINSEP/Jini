import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { mountOfficeSpreadsheets } from '../spreadsheets/page.mjs';

const fragment = await readFile(new URL('../spreadsheets/spreadsheets.html', import.meta.url), 'utf8');

test('mounts a spreadsheet without a grid adapter or stylesheet and exposes numeric chart inputs', async () => {
  const { window } = new JSDOM(fragment);
  const root = window.document.querySelector('section');
  const chartCalls = [];
  let disposed = 0;
  const spreadsheet = { title: 'Forecast', revision: 3, pending: 1, canUndo: true,
    workbook: { format: 'xlsx', worksheets: [{ name: 'Data', rows: 1, columns: 2, cells: [
      { row: 0, column: 0, value: '<North>' }, { row: 0, column: 1, value: 12 },
    ] }] },
    charts: [{ title: 'Quarter 1', sheet: 'Data', range: 'A1:B1', style: 'bar' }],
  };
  const app = mountOfficeSpreadsheets({ root, invoke: async (name, data) => {
    assert.equal(name, 'editorOpen');
    assert.deepEqual(data, {});
    return spreadsheet;
  } }, { mountChart: ({ rows, style }) => {
    chartCalls.push({ rows, style });
    return () => disposed++;
  } });
  await app.ready;
  assert.equal(root.querySelector('[data-title]').textContent, 'Forecast');
  assert.equal(root.querySelector('[data-preview] td').textContent, '<North>');
  assert.equal(root.querySelector('[data-review]').hidden, false);
  assert.deepEqual(chartCalls, [{ rows: [{ name: '<North>', value: 12 }], style: 'bar' }]);
  app.destroy();
  assert.equal(disposed, 1);
  window.close();
});
