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

/** One open workbook whose timers, grid and outside changes the test drives by hand. */
function followedSheet() {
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
  const target = { ref: 'budget' };
  const sheet = { window, settle, tick, revision: 1, opened: 0, mounted: 0, unsubscribed: 0, editing: false, patches: [],
    hold: undefined, grid: undefined, notify: undefined, title: () => root.querySelector('[data-title]').textContent };
  const snapshot = () => ({ title: 'Budget ' + sheet.revision, revision: sheet.revision, pending: 0, canUndo: false, charts: [],
    workbook: { format: 'xlsx', worksheets: [{ name: 'Data', rows: 1, columns: 1, cells: [] }] } });
  sheet.app = mountOfficeSpreadsheets({ root }, {
    target,
    appearance: () => ({ locale: 'en', dark: false }),
    bindings: {
      open: async () => { sheet.opened++; await sheet.hold; return snapshot(); },
      patch: async input => { sheet.patches.push(input.revision); sheet.revision++; return snapshot(); },
    },
    loadGrid: async () => options => {
      sheet.mounted++;
      sheet.grid = options;
      return { selection: () => undefined, capture: () => ({}), editing: () => sheet.editing, setDark() {}, setLocale() {}, dispose() {} };
    },
    subscribe: (subscribed, changed) => {
      assert.deepEqual(subscribed, target);
      sheet.notify = changed;
      return () => { sheet.unsubscribed++; };
    },
  });
  return sheet;
}

test('reopens the workbook after an outside change, once the open cell edit is saved', async () => {
  const sheet = followedSheet();
  await sheet.app.ready;
  await sheet.settle();
  sheet.revision = 2;
  sheet.notify();
  await sheet.settle();
  assert.equal(sheet.title(), 'Budget 2');

  sheet.editing = true;
  sheet.grid.onEditing();
  sheet.notify();
  await sheet.tick();
  assert.equal(sheet.opened, 2);
  sheet.editing = false;
  await sheet.tick();
  assert.equal(sheet.title(), 'Budget 3');
  await sheet.tick();
  assert.equal(sheet.opened, 3);

  sheet.grid.onEditing();
  sheet.notify();
  sheet.app.destroy();
  await sheet.tick();
  assert.equal(sheet.opened, 3);
  assert.equal(sheet.unsubscribed, 1);
  sheet.window.close();
});

test('keeps a cell edit that starts while an outside change is loading', async () => {
  const sheet = followedSheet();
  await sheet.app.ready;
  await sheet.settle();
  let release;
  sheet.hold = new Promise(resolve => { release = resolve; });
  sheet.revision = 2;
  sheet.notify();
  sheet.grid.onEditing();
  release();
  await sheet.settle();
  assert.equal(sheet.mounted, 1);
  assert.equal(sheet.title(), 'Budget 1');
  await sheet.tick();
  assert.deepEqual(sheet.patches, [1]);
  sheet.app.destroy();
  sheet.window.close();
});

test('keeps the grid when an outside change left the workbook as it was', async () => {
  const sheet = followedSheet();
  await sheet.app.ready;
  await sheet.settle();
  sheet.notify();
  await sheet.settle();
  assert.equal(sheet.opened, 2);
  assert.equal(sheet.mounted, 1);
  sheet.app.destroy();
  sheet.window.close();
});
