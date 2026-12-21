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
