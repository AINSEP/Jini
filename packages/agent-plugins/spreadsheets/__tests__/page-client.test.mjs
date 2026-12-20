import assert from 'node:assert/strict';
import { resolveObjectURL } from 'node:buffer';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { mountSpreadsheets } from '../ui/spreadsheets.mjs';

test('the page submits its selected recipe and displays attachment cell text literally', async t => {
  const html = await readFile(new URL('../ui/spreadsheets.html', import.meta.url), 'utf8');
  const dom = new JSDOM(html);
  const root = dom.window.document.querySelector('section');
  const calls = [];
  const invoke = async (name, args) => {
    calls.push([name, args]);
    if (name === 'spreadsheet_tables') return { tables: [{ name: 'sales', rowCount: 201 }] };
    assert.equal(name, 'spreadsheet_query');
    return { content: [{ type: 'text', text: JSON.stringify({
      columns: ['Product'], rows: [{ Product: '<img src=remote>' }], rowCount: 201, truncated: true,
    }) }] };
  };
  const mounted = mountSpreadsheets({ root, invoke });
  t.after(() => { mounted.destroy(); dom.window.close(); });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(root.querySelector('select').value, 'sales');
  root.querySelector('textarea').value = '[{"limit":1}]';
  root.querySelector('form').dispatchEvent(new dom.window.Event('submit', { cancelable: true }));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, [['spreadsheet_tables', {}], ['spreadsheet_query', { table: 'sales', steps: [{ limit: 1 }] }]]);
  assert.equal(root.querySelector('th').textContent, 'Product');
  assert.equal(root.querySelector('td').textContent, '<img src=remote>');
  assert.equal(root.querySelector('img'), null);
  assert.equal(root.querySelector('[role="status"]').textContent, 'Showing 1 of 201 rows');
});

test('the page downloads a complete CSV from consecutive export chunks', { timeout: 5000 }, async t => {
  const html = await readFile(new URL('../ui/spreadsheets.html', import.meta.url), 'utf8');
  const dom = new JSDOM(html);
  const root = dom.window.document.querySelector('section');
  const calls = [];
  let finish;
  const clicked = new Promise(resolve => { finish = resolve; });
  dom.window.HTMLAnchorElement.prototype.click = function () {
    finish({ name: this.download, blob: resolveObjectURL(this.href) });
  };
  const invoke = async (name, args) => {
    calls.push([name, args]);
    if (name === 'spreadsheet_tables') return { tables: [{ name: 'sales', rowCount: 1 }] };
    assert.equal(name, 'spreadsheet_export');
    if (args.exportId) return { fileName: 'sales.csv', mediaType: 'text/csv', data: 'Email\n', rowCount: 1 };
    return { fileName: 'sales.csv', mediaType: 'text/csv', data: 'Channel\n', rowCount: 1, exportId: 'opaque-id', nextOffset: 8 };
  };
  const mounted = mountSpreadsheets({ root, invoke });
  t.after(() => { mounted.destroy(); dom.window.close(); });
  await new Promise(resolve => setImmediate(resolve));
  root.querySelector('button[type="button"]').click();
  const download = await clicked;
  assert.equal(download.name, 'sales.csv');
  assert.equal(await download.blob.text(), 'Channel\nEmail\n');
  assert.deepEqual(calls, [
    ['spreadsheet_tables', {}],
    ['spreadsheet_export', { table: 'sales', steps: [], format: 'csv' }],
    ['spreadsheet_export', { exportId: 'opaque-id', offset: 8 }],
  ]);
});
