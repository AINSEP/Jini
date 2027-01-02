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

function enableGridLayout(window) {
  Object.assign(window, {
    ResizeObserver: class { observe() {} disconnect() {} },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  });
  for (const size of ['clientWidth', 'clientHeight']) Object.defineProperty(window.HTMLElement.prototype, size, { value: 100 });
}

test('loads the packaged spreadsheet toolbar when the editor mounts a grid', async t => {
  const { window } = new JSDOM('<main></main>');
  enableGridLayout(window);
  const names = ['window', 'document', 'MutationObserver'];
  const before = names.map(name => Object.getOwnPropertyDescriptor(globalThis, name));
  for (const name of names) Object.defineProperty(globalThis, name, { value: window[name], configurable: true });
  let destroy;
  t.after(() => {
    destroy?.();
    names.forEach((name, index) => before[index] ? Object.defineProperty(globalThis, name, before[index]) : delete globalThis[name]);
    window.close();
  });

  const commands = [];
  const adapter = createSpreadsheetPageAdapter({
    bindings: { open: async () => ({ title: 'Budget', pending: 0, revision: 1, charts: [],
      workbook: { format: 'xlsx', worksheets: [{ name: 'Data', cells: [], rows: 0, columns: 0 }] } }) },
    loadGrid: async () => () => ({
      selection: () => undefined,
      editing: () => false,
      run: command => commands.push(command),
      dispose() {},
    }),
  });
  const root = window.document.querySelector('main');
  destroy = await adapter.mount({
    root, route: { view: 'editor', params: { ref: 'book-1' } },
    signal: new window.AbortController().signal, t: message => message, locale: 'en',
  });
  const toolbar = root.querySelector('[role="toolbar"][aria-label="Spreadsheet tools"]');
  assert.ok(toolbar);
  assert.equal(toolbar.querySelectorAll('button[tabindex="0"]').length, 1);
  toolbar.querySelector('button[aria-label="Filter"]').click();
  assert.deepEqual(commands, ['filter']);
});

/** One open workbook whose timers, grid and outside changes the test drives by hand. */
function followedSheet(engine = {}) {
  const { window } = new JSDOM(fragment);
  const timers = new Set();
  enableGridLayout(window);
  Object.assign(window, {
    setTimeout: callback => { timers.add(callback); return callback; },
    clearTimeout: callback => timers.delete(callback),
  });
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const tick = () => {
    const due = [...timers];
    timers.clear();
    for (const callback of due) callback();
    return settle();
  };
  const root = window.document.querySelector('section');
  const target = { ref: 'budget' };
  const sheet = { window, settle, tick, revision: 1, opened: 0, mounted: 0, disposed: 0, unsubscribed: 0, value: 'first', cells: undefined, editing: false, patches: [],
    hold: undefined, sending: undefined, unsaved: () => [], left: [], grid: undefined, notify: undefined, title: () => root.querySelector('[data-title]').textContent };
  const snapshot = () => ({ title: 'Budget ' + sheet.revision, revision: sheet.revision, pending: 0, canUndo: false, charts: [],
    workbook: { format: 'xlsx', worksheets: [{ name: 'Data', rows: 1, columns: 1, cells: [] }], grid: sheet.stored } });
  sheet.app = mountOfficeSpreadsheets({ root }, {
    target,
    onLeaveSave: (saving, file) => sheet.left.push({ saving, file }),
    guardClose: guard => {
      sheet.guard = guard;
      return () => { sheet.guard = undefined; };
    },
    appearance: () => ({ locale: 'en', dark: false }),
    bindings: {
      open: async () => { sheet.opened++; await sheet.hold; return snapshot(); },
      patch: async (input, signal) => {
        sheet.patches.push(input.revision);
        sheet.refuse?.(input.patch);
        sheet.cells = input.patch.grid;
        await sheet.sending;
        assert.equal(signal.aborted, false);
        if (input.revision !== sheet.revision) throw Object.assign(new Error('Changed elsewhere.'), { code: 'revision-conflict' });
        sheet.revision++;
        return snapshot();
      },
    },
    loadGrid: async () => options => {
      sheet.mounted++;
      sheet.grid = options;
      return { selection: () => undefined, capture: () => sheet.value, editing: () => sheet.editing,
        finishEditing: async () => { sheet.editing = false; sheet.value = 'finished cell'; options.onChange(); },
        edits: async input => sheet.unsaved(input),
        setDark() {}, setLocale() {}, dispose() { sheet.disposed++; }, ...engine };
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

async function editedSheet() {
  const sheet = followedSheet();
  await sheet.app.ready;
  await sheet.settle();
  sheet.grid.onChange();
  return sheet;
}

test('saves the last edits when the page closes, including an open cell', async () => {
  const typed = await editedSheet();
  typed.app.destroy();
  assert.equal(typed.disposed, 1);
  assert.deepEqual(typed.left.map(({ file }) => file), [{ id: 'budget', title: 'Budget 1' }]);
  await typed.left[0].saving;
  assert.equal(typed.cells, 'first');

  const open = await editedSheet();
  open.editing = true;
  open.app.destroy();
  await open.left[0].saving;
  assert.equal(open.cells, 'finished cell');
  assert.equal(open.disposed, 1);

  const untouched = followedSheet();
  await untouched.app.ready;
  untouched.app.destroy();
  assert.deepEqual(untouched.left, []);
  for (const { window } of [typed, open, untouched]) window.close();
});

test('a closing page keeps a running save and adds the edits made after it', async () => {
  for (const later of [false, true]) {
    const sheet = await editedSheet();
    let release;
    sheet.sending = new Promise(resolve => { release = resolve; });
    await sheet.tick();
    assert.deepEqual(sheet.patches, [1]);
    if (later) { sheet.value = 'second'; sheet.grid.onChange(); }
    sheet.app.destroy();
    release();
    await sheet.left[0].saving;
    assert.deepEqual(sheet.patches, later ? [1, 2] : [1]);
    assert.equal(sheet.cells, later ? 'second' : 'first');
    sheet.window.close();
  }
});

test('reports the edits of a closing page that lost to a newer revision', async () => {
  const sheet = await editedSheet();
  sheet.revision = 2;
  sheet.app.destroy();
  await assert.rejects(sheet.left[0].saving, { code: 'revision-conflict' });
  sheet.window.close();
});

test('saves for a closing window at once, committing an open cell', async () => {
  const sheet = followedSheet();
  await sheet.app.ready;
  await sheet.settle();
  assert.equal(sheet.guard.unsaved(), false);
  sheet.editing = true;
  sheet.grid.onEditing();
  assert.equal(sheet.guard.unsaved(), true);
  const version = sheet.guard.version();
  await sheet.guard.save();
  assert.equal(sheet.cells, 'finished cell');
  assert.equal(sheet.guard.unsaved(), false);
  assert.equal(sheet.guard.version(), version);

  sheet.revision = 7;
  sheet.grid.onChange();
  const failing = sheet.guard.version();
  await sheet.guard.save();
  assert.equal(sheet.guard.unsaved(), true);
  assert.equal(sheet.guard.version(), failing);
  sheet.app.destroy();
  assert.equal(sheet.guard, undefined);
  sheet.window.close();
});

test('after a stale save, loads the latest workbook and keeps the unsaved values listed', async () => {
  const sheet = await editedSheet();
  const root = sheet.window.document.querySelector('section');
  let since;
  sheet.revision = 2;
  sheet.unsaved = input => { since = input.since; return [{ sheet: 'Data', row: 1, column: 27, value: 'mine' }]; };
  await sheet.tick();
  const latest = root.querySelector('[data-action="latest"]');
  assert.equal(latest.hidden, false);
  assert.equal(root.querySelector('[data-action="retry"]').hidden, true);
  latest.click();
  await sheet.settle();
  assert.equal(sheet.title(), 'Budget 2');
  assert.equal(since.length, 1);
  assert.equal(root.querySelector('[data-unsaved]').hidden, false);
  assert.equal(root.querySelector('[data-unsaved] li').textContent, 'Data!AB2: mine');
  assert.equal(latest.hidden, true);
  assert.deepEqual(sheet.patches, [1]);
  root.querySelector('[data-action="dismiss"]').click();
  await sheet.settle();
  assert.equal(root.querySelector('[data-unsaved]').hidden, true);
  sheet.app.destroy();
  sheet.window.close();
});

test('sends the whole grid when an incremental save is refused, so later saves are not blocked', async () => {
  let accepted = 0;
  const sheet = followedSheet({ captureChange: () => ({ patch: { op: 'sheet.grid' }, accept: () => { accepted++; },
    whole: () => ({ op: 'sheet.capture', grid: 'whole grid' }) }) });
  sheet.refuse = patch => {
    if (patch.op === 'sheet.grid') throw Object.assign(new Error('Refused.'), { code: 'invalid-data' });
  };
  await sheet.app.ready;
  await sheet.settle();
  sheet.grid.onChange();
  await sheet.tick();
  assert.equal(sheet.cells, 'whole grid');
  assert.equal(sheet.patches.length, 2);
  assert.equal(accepted, 1);
  assert.equal(sheet.guard.unsaved(), false);
  sheet.app.destroy();
  sheet.window.close();
});

for (const [name, code] of [['a stale revision', 'stale-revision'], ['an error without a code', undefined]]) {
  test('does not resend the whole grid after ' + name, async () => {
    const sheet = followedSheet({ captureChange: () => ({ patch: { op: 'sheet.grid' }, accept() {},
      whole: () => ({ op: 'sheet.capture', grid: 'whole grid' }) }) });
    sheet.refuse = () => { throw Object.assign(new Error('Not saved.'), { code }); };
    await sheet.app.ready;
    await sheet.settle();
    sheet.grid.onChange();
    await sheet.tick();
    assert.equal(sheet.patches.length, 1);
    assert.equal(sheet.cells, undefined);
    sheet.app.destroy();
    sheet.window.close();
  });
}

test('a closing window waits for the running save before saving the rest', async () => {
  const sheet = await editedSheet();
  let release;
  sheet.sending = new Promise(resolve => { release = resolve; });
  await sheet.tick();
  sheet.value = 'second';
  sheet.grid.onChange();
  const closing = sheet.guard.save();
  assert.deepEqual(sheet.patches, [1]);
  release();
  await closing;
  assert.deepEqual(sheet.patches, [1, 2]);
  assert.equal(sheet.cells, 'second');
  assert.equal(sheet.guard.unsaved(), false);
  sheet.app.destroy();
  sheet.window.close();
});

test('says when a workbook had too many styles to show, and what that leaves out', async () => {
  const plain = followedSheet();
  await plain.app.ready;
  assert.equal(plain.window.document.querySelector('[data-layout-notice]').hidden, true);

  const reduced = followedSheet();
  reduced.stored = JSON.stringify({ custom: { xlsxStylesOmitted: true } });
  await reduced.app.ready;
  await reduced.settle();
  const notice = reduced.window.document.querySelector('[data-layout-notice]');
  assert.equal(notice.hidden, false);
  assert.match(notice.textContent, /too many cell styles.*not exported/);
  plain.app.destroy();
  reduced.app.destroy();
});

test('draws the menu row with only the actions that can run, and says what an XLSX export leaves out', async () => {
  const { window } = new JSDOM(fragment);
  const root = window.document.querySelector('section');
  const drawn = [];
  let removed = 0;
  const renamed = [];
  const downloads = [];
  const snapshot = { title: 'Budget', revision: 2, pending: 0, canUndo: false, workbook: { format: 'xlsx', worksheets: [
    { name: 'Data', rows: 0, columns: 0, cells: [] },
  ] }, charts: [] };
  const app = mountOfficeSpreadsheets({ root }, {
    target: { ref: 'book-1' },
    bindings: { open: async () => snapshot, download: async input => downloads.push(input.format) },
    fileActions: { rename: async target => renamed.push(target) },
    loadChrome: async () => ({ mountSheetMenuRow: (_element, { chrome }) => {
      drawn.push(chrome);
      return { update: next => drawn.push(next), destroy: () => removed++ };
    } }),
  });
  await app.ready;
  const chrome = drawn.at(-1);
  assert.equal(typeof chrome.rename, 'function');
  assert.equal(typeof chrome.exportXlsx, 'function');
  assert.equal(chrome.duplicate, undefined);
  assert.equal(chrome.trash, undefined);
  assert.equal(chrome.undoSaved, undefined);
  assert.equal(chrome.run, undefined);
  assert.equal(root.querySelector('.jini-office-spreadsheets__menu').hidden, true);
  await chrome.rename();
  await chrome.exportXlsx();
  assert.deepEqual(renamed, [{ ref: 'book-1' }]);
  assert.deepEqual(downloads, ['xlsx']);
  app.destroy();
  assert.equal(removed, 1);
  window.close();
});

test('shows the warnings a download returns, for a CSV export too', async () => {
  const { window } = new JSDOM(fragment);
  const root = window.document.querySelector('section');
  const snapshot = { title: 'Budget', revision: 2, pending: 0, canUndo: false, workbook: { format: 'xlsx', worksheets: [
    { name: 'Data', rows: 0, columns: 0, cells: [] },
  ] }, charts: [] };
  const blank = 'CSV has blank formula results in A1.';
  const lost = 'Icon-set conditional formats are not included.';
  const replies = [
    { name: 'Budget.csv', warnings: [blank] }, undefined, { name: 'Budget.xlsx', warnings: [lost, lost] }, { warnings: 'not a list' },
  ];
  const app = mountOfficeSpreadsheets({ root }, {
    target: { ref: 'book-1' }, locale: 'es', bindings: { open: async () => snapshot, download: async () => replies.shift() },
  });
  await app.ready;
  const notice = root.querySelector('[data-export-notice]');
  const exportAs = async format => {
    root.querySelector(`[data-action="${format}"]`).click();
    await new Promise(resolve => setImmediate(resolve));
    return [notice.hidden, notice.textContent];
  };
  assert.deepEqual(await exportAs('csv'), [false, blank]);
  assert.deepEqual(await exportAs('csv'), [true, '']);
  assert.deepEqual(await exportAs('xlsx'), [false, 'Los formatos condicionales con iconos no se incluyen.']);
  assert.deepEqual(await exportAs('csv'), [true, '']);
  app.destroy();
  window.close();
});

test('passes every series of a chart to the host renderer, named by the header row', async () => {
  const { window } = new JSDOM(fragment);
  const root = window.document.querySelector('section');
  const values = [['Name', 'Q1', 'Q2'], ['Cara', 3, 4], ['Ada', 10, null]];
  const cells = values.flatMap((line, row) => line.map((value, column) => ({ row, column, value })));
  const spreadsheet = { title: 'Scores', revision: 1, pending: 0, canUndo: false,
    workbook: { format: 'xlsx', worksheets: [{ name: 'Data', rows: 3, columns: 3, cells }] },
    charts: [{ title: 'Quarters', sheet: 'Data', range: 'A1:C3', style: 'stacked-bar' }] };
  const calls = [];
  const app = mountOfficeSpreadsheets({ root, invoke: async () => spreadsheet }, {
    mountChart: ({ container: _container, ...input }) => { calls.push(input); return () => {}; },
  });
  await app.ready;
  assert.deepEqual(calls, [{ style: 'stacked-bar', series: ['Q1', 'Q2'],
    rows: [{ name: 'Cara', value: 3, values: [3, 4] }, { name: 'Ada', value: 10, values: [10, null] }] }]);
  app.destroy();
  window.close();
});
