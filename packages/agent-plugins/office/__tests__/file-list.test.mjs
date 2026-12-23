import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { JSDOM } from 'jsdom';
import { createDocsPage } from '../docs/page.mjs';
import { createSpreadsheetPageAdapter } from '../spreadsheets/page.mjs';

const rows = [
  { ref: 'a', title: 'Alpha', revision: 1, updatedAt: '2026-01-02T12:00:00Z' },
  { ref: 'b', title: 'Beta', revision: 4, updatedAt: '2026-03-02T12:00:00Z' },
];

const allTools = { tools: ['doc_create', 'doc_rename', 'doc_duplicate', 'doc_trash'] };

async function mount(t, { hooks = allTools, adapter, params, reply = () => undefined } = {}) {
  const { window } = new JSDOM('<main></main>');
  const root = window.document.querySelector('main');
  const controller = new window.AbortController();
  const calls = [];
  const opened = [];
  const invoke = async (name, input) => {
    calls.push([name, input]);
    const answer = await reply(name, input);
    if (answer !== undefined) return answer;
    if (name !== 'doc_list' && name !== 'sheet_list') return {};
    if (input.trash) return [{ ref: 'c', title: 'Gone', revision: 2 }];
    return rows.filter(row => !input.search || row.title.includes(input.search));
  };
  const mounted = (adapter ?? createDocsPage(hooks)).mount({ root, invoke, signal: controller.signal, locale: 'en', t: text => text,
    route: { view: 'list', params }, open: async (...target) => { opened.push(target); } });
  t.after(() => { controller.abort(); window.close(); });
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const titles = () => [...root.querySelectorAll('.jini-office-file-title')].map(node => node.textContent);
  const find = label => [...root.querySelectorAll('button')]
    .find(node => (node.getAttribute('aria-label') ?? node.textContent) === label);
  const click = async label => {
    find(label).click();
    await settle();
  };
  // A keyboard user has focus on the button they activate.
  const press = async label => {
    find(label).focus();
    await click(label);
  };
  const submit = async value => {
    root.querySelector('form input').value = value;
    root.querySelector('form').dispatchEvent(new window.Event('submit', { cancelable: true }));
    await settle();
  };
  const type = async value => {
    const input = root.querySelector('input[type="search"]');
    input.value = value;
    input.dispatchEvent(new window.Event('input'));
    await delay(250);
  };
  const focused = () => window.document.activeElement.getAttribute('aria-label')
    ?? window.document.activeElement.textContent;
  return { root, calls, opened, controller, mounted, settle, titles, click, press, focused, submit, type };
}

const commands = calls => calls.filter(([name]) => name !== 'doc_list');

test('keeps the full file name in the accessible action and the tooltip short', async t => {
  const title = 'A long report name '.repeat(6).trim();
  const page = await mount(t, { reply: () => [{ ref: 'a', title, revision: 1 }] });
  await page.mounted;
  const duplicate = page.root.querySelector('[data-action="duplicate"]');
  assert.equal(duplicate.getAttribute('aria-label'), `Duplicate ${title}`);
  assert.equal(duplicate.title, 'Duplicate');
});

test('filters by all, recent, trash and search, with an empty state for each', async t => {
  const page = await mount(t);
  await page.mounted;
  assert.deepEqual(page.titles(), ['Alpha', 'Beta']);
  await page.click('Recent');
  assert.deepEqual(page.titles(), ['Beta', 'Alpha']);
  await page.click('Trash');
  assert.deepEqual(page.titles(), ['Gone']);
  assert.deepEqual(page.calls.at(-1), ['doc_list', { trash: true }]);
  await page.click('All');
  await page.type('Bet');
  assert.deepEqual(page.titles(), ['Beta']);
  await page.type('zzz');
  assert.equal(page.root.querySelector('.jini-office-empty-title').textContent, 'Nothing matches your search');
});

test('renames, duplicates, trashes and restores with the row revision', async t => {
  const page = await mount(t, { reply: (name, input) => (input.trashed ? { message: 'Waiting for review.' } : undefined) });
  await page.mounted;
  await page.click('Rename Alpha');
  await page.submit('Renamed');
  await page.click('Duplicate Alpha');
  await page.click('Move Beta to Trash');
  assert.equal(page.root.querySelector('.jini-office-notice').textContent, 'Waiting for review.');
  await page.click('Trash');
  await page.click('Restore Gone');
  assert.deepEqual(commands(page.calls), [
    ['doc_rename', { id: 'a', revision: 1, title: 'Renamed' }],
    ['doc_duplicate', { id: 'a', revision: 1 }],
    ['doc_trash', { id: 'b', revision: 4, trashed: true }],
    ['doc_trash', { id: 'c', revision: 2, trashed: false }],
  ]);
});

test('creates a file and opens it', async t => {
  const page = await mount(t, { reply: name => (name === 'doc_create' ? { id: 'new', revision: 1 } : undefined) });
  await page.mounted;
  await page.click('New');
  await page.submit('Plan');
  assert.deepEqual(commands(page.calls), [['doc_create', { title: 'Plan' }]]);
  assert.deepEqual(page.opened, [['docs', 'editor', { ref: 'new' }]]);
});

test('shows a tool error with its own text and code', async t => {
  const error = { code: 'stale-revision', message: 'The document changed.' };
  const page = await mount(t, { reply: name => (name === 'doc_duplicate' ? { error } : undefined) });
  await page.mounted;
  await page.click('Duplicate Alpha');
  const alert = page.root.querySelector('[role="alert"]');
  assert.equal(alert.textContent, 'The document changed. stale-revision');
  assert.equal(alert.dataset.code, 'stale-revision');
});

test('ignores a list reply that arrives after the page is aborted', async t => {
  const pending = Promise.withResolvers();
  const page = await mount(t, { reply: () => pending.promise });
  page.controller.abort();
  pending.resolve(rows);
  await page.mounted;
  assert.deepEqual(page.titles(), []);
});

test('leaves out the controls for tools the host does not name', async t => {
  for (const hooks of [{}, { tools: ['doc_list'] }]) {
    const page = await mount(t, { hooks });
    await page.mounted;
    assert.deepEqual(page.titles(), ['Alpha', 'Beta']);
    assert.equal(page.root.querySelector('.jini-office-new'), null);
    assert.equal(page.root.querySelector('[data-action]'), null);
    assert.ok(page.root.querySelector('input[type="search"]'));
  }
});

test('keeps the typed name when a rename fails', async t => {
  const error = { code: 'stale-revision', message: 'The document changed.' };
  const page = await mount(t, { reply: name => (name === 'doc_rename' ? { error } : undefined) });
  await page.mounted;
  await page.click('Rename Alpha');
  const input = page.root.querySelector('form input');
  input.value = 'Typed name';
  input.dispatchEvent(new input.ownerDocument.defaultView.Event('input', { bubbles: true }));
  await page.submit('Typed name');
  assert.equal(page.root.querySelector('form input').value, 'Typed name');
  assert.equal(page.focused(), 'New name for Alpha');
  await page.click('Cancel');
  assert.equal(page.root.querySelector('form'), null);
});

test('returns keyboard focus to the list after a command', async t => {
  let listed = rows;
  const page = await mount(t, { reply: (name, input) => {
    if (name === 'doc_trash') listed = listed.filter(row => row.ref !== input.id);
    return name === 'doc_list' ? listed : undefined;
  } });
  await page.mounted;
  await page.press('Duplicate Alpha');
  assert.equal(page.focused(), 'Duplicate Alpha');
  await page.press('Move Alpha to Trash');
  assert.equal(page.focused(), 'Beta');
  await page.press('Move Beta to Trash');
  assert.equal(page.focused(), 'Search by name');
});

test('seeds the search box from a routed query and can clear it', async t => {
  const page = await mount(t, { params: { query: { query: 'Bet' } } });
  await page.mounted;
  assert.equal(page.root.querySelector('input[type="search"]').value, 'Bet');
  assert.deepEqual(page.calls.at(-1), ['doc_list', { search: 'Bet' }]);
  await page.type('');
  assert.deepEqual(page.calls.at(-1), ['doc_list', {}]);
});

test('runs each spreadsheet action through the host functions', async t => {
  const ran = [];
  const record = name => (...args) => { ran.push([name, ...args.slice(0, -1).map(arg => arg.ref ?? arg)]); };
  const actions = Object.fromEntries(['rename', 'duplicate', 'trash', 'restore'].map(name => [name, record(name)]));
  actions.create = title => { ran.push(['create', title]); return 'new'; };
  const page = await mount(t, { adapter: createSpreadsheetPageAdapter({ actions }),
    reply: (name, input) => (input.trash ? [{ ref: 'c', title: 'Gone' }] : [{ ref: 'a', title: 'Alpha' }]) });
  await page.mounted;
  await page.click('Rename Alpha');
  await page.submit('Renamed');
  await page.click('Duplicate Alpha');
  await page.click('Move Alpha to Trash');
  await page.click('Trash');
  await page.click('Restore Gone');
  await page.click('All');
  await page.click('New');
  await page.submit('Budget');
  assert.deepEqual(ran, [['rename', 'a', 'Renamed'], ['duplicate', 'a'], ['trash', 'a'], ['restore', 'c'], ['create', 'Budget']]);
  assert.deepEqual(page.opened, [['spreadsheets', 'editor', { ref: 'new' }]]);
});

test('shows no spreadsheet controls without host functions', async t => {
  const page = await mount(t, { adapter: createSpreadsheetPageAdapter(), reply: () => rows });
  await page.mounted;
  assert.deepEqual(page.titles(), ['Alpha', 'Beta']);
  assert.equal(page.root.querySelector('.jini-office-new'), null);
  assert.equal(page.root.querySelector('[data-action]'), null);
});

test('keeps the caret in an open rename when a search reload rebuilds the rows', async t => {
  const page = await mount(t);
  await page.mounted;
  await page.click('Rename Alpha');
  page.root.querySelector('form input').setSelectionRange(1, 3);
  const search = page.root.querySelector('input[type="search"]');
  search.value = 'Al';
  search.dispatchEvent(new search.ownerDocument.defaultView.Event('input'));
  await delay(250);
  assert.equal(page.focused(), 'New name for Alpha');
  const { selectionStart, selectionEnd } = page.root.querySelector('form input');
  assert.deepEqual([selectionStart, selectionEnd], [1, 3]);
});

test('keeps focus on a row button when a search reload rebuilds the rows', async t => {
  const page = await mount(t);
  await page.mounted;
  const search = page.root.querySelector('input[type="search"]');
  search.value = 'Al';
  search.dispatchEvent(new search.ownerDocument.defaultView.Event('input'));
  page.root.querySelector('[aria-label="Duplicate Alpha"]').focus();
  await delay(250);
  assert.deepEqual(page.titles(), ['Alpha']);
  assert.equal(page.focused(), 'Duplicate Alpha');
});

test('gives the list a column that can shrink, so a long title cannot widen the page', async t => {
  const { window } = new JSDOM('<div class="jini-office-file-list"></div>');
  t.after(() => window.close());
  const style = window.document.createElement('style');
  style.textContent = await readFile(new URL('../ui/styles.css', import.meta.url), 'utf8');
  window.document.head.append(style);
  const list = window.document.querySelector('.jini-office-file-list');
  assert.equal(window.getComputedStyle(list).getPropertyValue('grid-template-columns'), 'minmax(0, 1fr)');
});
