import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { mountOffice } from '../ui/office.mjs';
import { createSpreadsheetPageAdapter, mountOfficeSpreadsheets } from '../spreadsheets/page.mjs';

import { spreadsheetFragment as fragment } from '../spreadsheets/fragment.mjs';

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

test('routes the shared Office catalog to the spreadsheet editor with an opaque workbook ref', async () => {
  const { window } = new JSDOM('<main></main>');
  const root = window.document.querySelector('main');
  const ref = 'workspace-budget';
  const calls = [];
  const bindings = {
    async open(target) {
      calls.push(target);
      return { title: 'Budget', revision: 1, pending: 0, canUndo: false, workbook: {
        format: 'xlsx', worksheets: [{ name: 'Data', rows: 1, columns: 1, cells: [{ row: 0, column: 0, value: 42 }] }],
      }, charts: [] };
    },
  };
  const office = mountOffice({ root, invoke: async (name, query) => {
    assert.equal(name, 'sheet_list');
    assert.deepEqual(query, {});
    return [{ ref, title: 'Budget' }];
  } }, { initial: { piece: 'spreadsheets' }, loaders: {
    spreadsheets: async () => createSpreadsheetPageAdapter({ bindings }),
  } });
  await office.ready;
  assert.equal(root.querySelector('[data-view="list"] li').textContent, 'Budget');
  root.querySelector('[data-view="list"] li button').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, [{ ref }]);
  assert.equal(root.querySelector('[data-view="editor"] [data-preview] td').textContent, '42');
  office.destroy();
  assert.equal(root.childElementCount, 0);
  window.close();
});

test('reopens the workbook after an outside change, once the open cell edit is saved', async () => {
  const { window } = new JSDOM(fragment);
  const timers = new Set();
  Object.assign(window, {
    ResizeObserver: class { observe() {} disconnect() {} },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    setTimeout: callback => { timers.add(callback); return callback; },
    clearTimeout: callback => timers.delete(callback),
  });
  for (const size of ['clientWidth', 'clientHeight']) Object.defineProperty(window.HTMLElement.prototype, size, { value: 100 });
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const tick = () => {
    const due = [...timers];
    timers.clear();
    for (const callback of due) callback();
    return settle();
  };
  const root = window.document.querySelector('section');
  const title = () => root.querySelector('[data-title]').textContent;
  const target = { ref: 'budget' };
  let revision = 1;
  let opened = 0;
  let unsubscribed = 0;
  let editing = false;
  let grid;
  let notify;
  const snapshot = () => ({ title: 'Budget ' + revision, revision, pending: 0, canUndo: false, charts: [],
    workbook: { format: 'xlsx', worksheets: [{ name: 'Data', rows: 1, columns: 1, cells: [] }] } });
  const app = mountOfficeSpreadsheets({ root }, {
    target,
    appearance: () => ({ locale: 'en', dark: false }),
    bindings: {
      open: async () => { opened++; return snapshot(); },
      patch: async () => { revision++; return snapshot(); },
    },
    loadGrid: async () => options => {
      grid = options;
      return { selection: () => undefined, capture: () => ({}), editing: () => editing, setDark() {}, setLocale() {}, dispose() {} };
    },
    subscribe: (subscribed, changed) => {
      assert.deepEqual(subscribed, target);
      notify = changed;
      return () => { unsubscribed++; };
    },
  });
  await app.ready;
  await settle();
  revision = 2;
  notify();
  await settle();
  assert.equal(title(), 'Budget 2');

  editing = true;
  grid.onEditing();
  notify();
  await tick();
  assert.equal(opened, 2);
  editing = false;
  await tick();
  assert.equal(title(), 'Budget 3');
  await tick();
  assert.equal(opened, 3);

  grid.onEditing();
  notify();
  app.destroy();
  await tick();
  assert.equal(opened, 3);
  assert.equal(unsubscribed, 1);
  window.close();
});
