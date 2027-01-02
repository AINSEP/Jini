import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { createDocsPage } from '../docs/page.mjs';
import { bindDocumentTools } from '../tools/document.mjs';
import { mountOffice } from '../ui/office.mjs';

test('mounts an editor, synchronizes live edits and reviews saved suggestions', async t => {
  const { window } = new JSDOM('<main></main>');
  const root = window.document.querySelector('main');
  const target = { ref: 'doc-address' };
  let snapshot = { target, html: '<p>Opening</p>', revision: 1, title: 'Report', canUndo: false, pending: 0 };
  const writes = [];
  const downloads = [];
  const saves = [];
  let request;
  let disconnected = false;
  let destroyed = false;
  const docs = {
    open: async address => { assert.deepEqual(address, target); return snapshot; },
    edit: async input => {
      assert.equal(input.expectedRevision, snapshot.revision);
      writes.push(input);
      snapshot = { ...snapshot, html: input.patch.html, revision: snapshot.revision + 1, pending: Number(input.suggestion), canUndo: true };
      return snapshot;
    },
    save: async input => { saves.push(input); return snapshot; },
    export: async input => {
      assert.deepEqual(input, { ...target, expectedRevision: 3, format: 'html' });
      return { name: 'Report.html', mimeType: 'text/html', bytes: new TextEncoder().encode(snapshot.html) };
    },
    accept: async input => {
      assert.equal(input.expectedRevision, snapshot.revision);
      snapshot = { ...snapshot, pending: 0, revision: snapshot.revision + 1 };
      return snapshot;
    },
  };
  const loader = async () => createDocsPage({
    docs,
    delivery: { download: file => downloads.push(new TextDecoder().decode(file.bytes)) },
    connectLive(address, callback) {
      assert.deepEqual(address, target);
      request = callback;
      return () => { disconnected = true; };
    },
    loadEditor: async () => ({
      mountEditor({ html, onChange }) {
        let content = html;
        let revision = 10;
        return {
          render(next) { content = next; },
          read: () => ({ html: content, revision, selection: null }),
          update(expected, next) {
            if (expected !== revision) return false;
            content = next;
            revision += 1;
            onChange(next);
            return true;
          },
          destroy() { destroyed = true; },
        };
      },
    }),
  });
  const office = mountOffice({ root }, { loaders: { docs: loader }, initial: { piece: 'docs', view: 'editor', params: target } });
  t.after(office.destroy);
  await office.ready;
  const signal = new AbortController().signal;
  assert.deepEqual(await request({ address: target, type: 'read' }, signal), {
    html: '<p>Opening</p>', revision: 10, storedRevision: 1, dirty: false,
  });
  assert.equal(await request({ address: target, type: 'update', revision: 9, html: '<p>stale</p>' }, signal), undefined);
  assert.deepEqual(await request({ address: target, type: 'update', revision: 10, html: '<p>Revised</p>' }, signal), {
    html: '<p>Revised</p>', revision: 11, storedRevision: 1, dirty: true,
  });
  assert.equal((await request({ address: target, type: 'save', revision: 11, storedRevision: 1 }, signal)).storedRevision, 2);
  assert.equal(writes[0].suggestion, false);
  await request({ address: target, type: 'update', revision: 11, html: '<p>Suggested</p>' }, signal);
  const action = label => [...root.querySelectorAll('button')].find(button => button.textContent === label);
  action('Suggestion mode').click();
  action('Save document').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(writes[1].suggestion, true);
  assert.equal(root.querySelector('[data-suggested]').dataset.suggested, 'true');
  assert.equal(await request({ address: target, type: 'read' }, signal), undefined);
  action('Save document').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(saves, [{ ...target, expectedRevision: 3 }]);
  action('Export HTML').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(downloads, ['<p>Suggested</p>']);
  assert.equal(snapshot.pending, 1);
  action('Accept suggestions').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(root.querySelector('[data-suggested]').dataset.suggested, 'false');
  assert.equal(snapshot.revision, 4);
  office.destroy();
  assert.equal(disconnected, true);
  assert.equal(destroyed, true);
});

/** One open document in the Office shell. `type` changes its text as a user would. */
async function openDocument(t, edit) {
  const { window } = new JSDOM('<main></main>');
  const target = { ref: 'plan' };
  const failures = [];
  let html = '<p>Opening</p>';
  let type;
  const docs = { open: async () => ({ target, html, revision: 1, title: 'Plan', canUndo: false, pending: 0 }), edit };
  const loadEditor = async () => ({ mountEditor: ({ onChange }) => {
    type = next => { html = next; onChange(next); };
    return { render() {}, read: () => ({ html, revision: 1, selection: null }), destroy() { html = undefined; } };
  } });
  const root = window.document.querySelector('main');
  const office = mountOffice({ root }, {
    loaders: { docs: async () => createDocsPage({ docs, loadEditor }), slides: async () => ({ mount() {} }) },
    initial: { piece: 'docs', view: 'editor', params: target }, onSaveFailed: failure => failures.push(failure),
  });
  t.after(office.destroy);
  await office.ready;
  const click = label => [...root.querySelectorAll('button')].find(button => button.textContent === label).click();
  return { window, office, failures, type, click };
}

test('saves unsaved text once when the document closes and reports a conflict', async t => {
  const edits = [];
  const saved = await openDocument(t, async input => { edits.push(input); return { ...input, revision: 2, pending: 0 }; });
  saved.type('<p>Typed</p>');
  saved.click('Suggestion mode');
  await saved.office.open('slides');
  assert.deepEqual(edits, [{ ref: 'plan', expectedRevision: 1, suggestion: true,
    patch: { op: 'doc.edit', html: '<p>Typed</p>', review: true } }]);

  const running = Promise.withResolvers();
  let writes = 0;
  const conflicted = await openDocument(t, () => { writes += 1; return running.promise; });
  conflicted.type('<p>Typed</p>');
  conflicted.click('Save document');
  await conflicted.office.open('slides');
  running.reject(Object.assign(new Error('Changed elsewhere.'), { code: 'revision-conflict' }));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(writes, 1);
  assert.deepEqual(conflicted.failures, [{ piece: 'docs', code: 'revision-conflict', message: 'Changed elsewhere.', id: 'plan', title: 'Plan' }]);

  const untouched = await openDocument(t, () => assert.fail('Nothing changed.'));
  await untouched.office.open('slides');
  assert.deepEqual(untouched.failures, []);
});

test('saves unsaved text when the window tries to close', async t => {
  const edits = [];
  const saved = await openDocument(t, async input => { edits.push(input); return { ...input, revision: 2, pending: 0 }; });
  const refusesClose = () => {
    const event = new saved.window.Event('beforeunload', { cancelable: true });
    saved.window.dispatchEvent(event);
    return event.defaultPrevented;
  };
  assert.equal(refusesClose(), false);
  saved.type('<p>Typed</p>');
  saved.click('Suggestion mode');
  assert.equal(refusesClose(), true);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(edits.map(({ suggestion, patch }) => [suggestion, patch.html]), [[true, '<p>Typed</p>']]);
  assert.equal(refusesClose(), false);
});

test('routes only the deleting branch of the legacy trash command to the host action', async () => {
  const calls = [];
  const binding = bindDocumentTools({
    commands: {},
    catalog: {
      invoke: context => calls.push(['restore', context.input.revision]),
      requestDelete: context => calls.push(['delete', context.input.revision]),
    },
  });
  await binding.invoke({ id: 'doc.trash', input: { trashed: true, revision: 4 } });
  await binding.invoke({ id: 'doc.trash', input: { trashed: false, revision: 5 } });
  assert.deepEqual(calls, [['delete', 4], ['restore', 5]]);
});

test('hands the menu row the actions that can run now', async () => {
  const { window } = new JSDOM('<main></main>');
  const root = window.document.querySelector('main');
  const target = { ref: 'doc-1' };
  const snapshot = { target, html: '<p>Plan</p>', revision: 1, title: 'Plan', canUndo: false, pending: 0 };
  const shown = [];
  let onChange;
  const editor = { read: () => ({ html: '<p>New</p>', revision: 2 }), render() {}, setReadOnly() {}, destroy() {}, setChrome: chrome => shown.push(chrome) };
  const renamed = [];
  const page = createDocsPage({
    docs: { open: async () => snapshot, edit: async () => ({ ...snapshot, revision: 2 }) },
    fileActions: { rename: async ref => { renamed.push(ref); } },
    loadEditor: async () => ({ mountEditor: options => { onChange = options.onChange; return editor; } }),
  });
  const destroy = await page.mount({ root, t: value => value, signal: new window.AbortController().signal, route: { view: 'editor', params: target } });
  assert.deepEqual(Object.keys(shown.at(-1)).sort(), ['rename', 'status', 'suggestion']);
  onChange('<p>New</p>');
  assert.equal(shown.at(-1).status, 'Unsaved changes');
  assert.equal(typeof shown.at(-1).save, 'function');
  shown.at(-1).rename();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(renamed, [target]);
  destroy?.();
  window.close();
});

test('routes the structure commands to the document editor and names what a removal will delete', async () => {
  const calls = [];
  const commands = { edit: (id, input) => { calls.push([id, input]); return { revision: input.revision + 1 }; } };
  const port = bindDocumentTools({ commands, catalog: {} });
  for (const id of ['doc.page', 'doc.insert_element', 'doc.remove_element', 'doc.edit_table', 'doc.move_section']) {
    assert.deepEqual(await port.invoke({ id, input: { revision: 1 } }), { revision: 2 });
  }
  assert.deepEqual(calls.map(([id]) => id), ['doc.page', 'doc.insert_element', 'doc.remove_element', 'doc.edit_table', 'doc.move_section']);
  assert.deepEqual(await port.describeAffectedResources({ id: 'doc.remove_element',
    input: { element: 'table_rows', table: 1, index: 2, count: 3, revision: 4 } }),
  ['Remove: table rows', 'Table: 1', 'Number: 2', 'How many: 3', 'Revision: 4', 'Office documents']);
  assert.deepEqual(await port.describeAffectedResources({ id: 'doc.page', input: {} }), ['Office documents']);
  const { default: manifest } = await import('../jini-agent-tools.json', { with: { type: 'json' } });
  assert.equal(manifest.tools.find(tool => tool.name === 'doc_remove_element').effect, 'destructive');
  for (const name of ['doc_page', 'doc_insert_element', 'doc_remove_element', 'doc_edit_table', 'doc_move_section']) {
    const tool = manifest.tools.find(entry => entry.name === name);
    const { default: module } = await import(`../${tool.module}`);
    assert.equal(typeof module.withWorkspace, 'function', name);
  }
});

test('shows what an export or its delivery warns about, until the next action', async t => {
  const { window } = new JSDOM('<main></main>');
  const root = window.document.querySelector('main');
  const snapshot = { target: { ref: 'doc' }, html: '<p>Opening</p>', revision: 1, title: 'Report', canUndo: false, pending: 0 };
  const files = [{ name: 'Report.docx', warnings: ['A video is exported as a link.'] }, { name: 'Report.md' }, { name: 'Report.md' }];
  const delivered = [{ warnings: ['The file was renamed.', 'A video is exported as a link.'] }, undefined, { warnings: ['The file was renamed.'] }];
  const office = mountOffice({ root }, { loaders: { docs: async () => createDocsPage({
    docs: { open: async () => snapshot, export: async () => files.shift() },
    delivery: { download: () => delivered.shift() },
    loadEditor: async () => ({ mountEditor: () => ({ render() {}, read: () => ({ html: snapshot.html, revision: 1 }), destroy() {} }) }),
  }) }, initial: { piece: 'docs', view: 'editor', params: { ref: 'doc' } } });
  t.after(office.destroy);
  await office.ready;
  const exportAs = async label => {
    [...root.querySelectorAll('button')].find(button => button.textContent === label).click();
    await new Promise(resolve => setImmediate(resolve));
    return root.querySelector('.jini-office-docs-status').textContent;
  };
  assert.equal(await exportAs('Export DOCX'), 'A video is exported as a link. The file was renamed.');
  assert.equal(await exportAs('Export MD'), '');
  assert.equal(await exportAs('Export MD'), 'The file was renamed.');
});
