import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { JSDOM } from 'jsdom';
import { createDocsPage } from '../docs/page.mjs';

const rows = [
  { ref: 'a', title: 'Alpha', revision: 1, updatedAt: '2026-01-02T12:00:00Z' },
  { ref: 'b', title: 'Beta', revision: 4, updatedAt: '2026-03-02T12:00:00Z' },
];

async function mount(t, { tools, reply = () => undefined } = {}) {
  const { window } = new JSDOM('<main></main>');
  const root = window.document.querySelector('main');
  const controller = new window.AbortController();
  const calls = [];
  const opened = [];
  const invoke = async (name, input) => {
    calls.push([name, input]);
    const answer = await reply(name, input);
    if (answer !== undefined) return answer;
    if (name !== 'doc_list') return {};
    if (input.trash) return [{ ref: 'c', title: 'Gone', revision: 2 }];
    return rows.filter(row => !input.search || row.title.includes(input.search));
  };
  const mounted = createDocsPage({ tools }).mount({ root, invoke, signal: controller.signal, locale: 'en', t: text => text,
    route: { view: 'list' }, open: async (...target) => { opened.push(target); } });
  t.after(() => { controller.abort(); window.close(); });
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const titles = () => [...root.querySelectorAll('.jini-office-file-title')].map(node => node.textContent);
  const click = async label => {
    [...root.querySelectorAll('button')].find(node => (node.getAttribute('aria-label') ?? node.textContent) === label).click();
    await settle();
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
  return { root, calls, opened, controller, mounted, settle, titles, click, submit, type };
}

const commands = calls => calls.filter(([name]) => name !== 'doc_list');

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

test('leaves out the controls for tools the host does not provide', async t => {
  const page = await mount(t, { tools: ['doc_list'] });
  await page.mounted;
  assert.deepEqual(page.titles(), ['Alpha', 'Beta']);
  assert.equal(page.root.querySelector('.jini-office-new'), null);
  assert.equal(page.root.querySelector('[data-action]'), null);
});
