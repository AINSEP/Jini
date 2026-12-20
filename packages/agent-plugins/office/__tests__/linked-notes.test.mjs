import assert from 'node:assert/strict';
import test from 'node:test';
import { createNotesPage } from '../notes/page.mjs';
import { createStickiesPage } from '../stickies/page.mjs';
import { bindNoteTools, bindStickyTools } from '../tools/linked-notes.mjs';

test('binds delete approval to the reviewed revision and leaves regular note updates direct', async () => {
  let current = { id: 'note', title: 'Note', revision: 2 };
  let approval;
  const removed = [];
  const port = bindNoteTools({
    notes: {
      get: () => current,
      update: input => { current = { ...input, revision: input.revision + 1 }; return current; },
    },
    moveToTrash: input => {
      assert.equal(input.revision, current.revision);
      removed.push(input);
    },
    requestDelete: input => { approval = input; return { approval: true }; },
  });
  const stale = await port.invoke({ id: 'note.remove', input: { id: 'note', revision: 1 } });
  assert.equal(stale.error.code, 'stale-revision');
  assert.equal(approval, undefined);
  const saved = await port.invoke({ id: 'note.update', input: { ...current, title: 'Changed' } });
  assert.equal(saved.revision, 3);
  assert.equal(approval, undefined);
  assert.deepEqual(await port.invoke({ id: 'note.remove', input: { id: 'note', revision: 3 } }), { approval: true });
  assert.equal(approval.revision, 3);
  assert.deepEqual(removed, []);
  assert.equal(await approval.apply(), null);
  assert.deepEqual(removed, [{ id: 'note', revision: 3 }]);
  current = { ...current, revision: 4 };
  await assert.rejects(approval.apply(), { code: 'stale-revision' });
  assert.deepEqual(removed, [{ id: 'note', revision: 3 }]);
});

test('preserves uncapped sticky results and the dotted command wire', async () => {
  const items = Array.from({ length: 75 }, (_, index) => ({ id: String(index) }));
  const port = bindStickyTools({ stickies: { list: () => items, desktopAvailable: false } });
  assert.deepEqual(await port.invoke({ id: 'stickies.list', input: { offset: 10 } }), {
    items: items.slice(10), total: 75, desktopAvailable: false,
  });
});

test('loads the appropriate optional Notes and Sticky view only on mount', async () => {
  const signal = new AbortController().signal;
  const bridge = {};
  const ui = {};
  const root = {};
  const notes = createNotesPage({
    bridge, ui,
    loadPage: async () => ({ mountNotes: input => {
      assert.equal(input.ui.useRecordId(), 'selected-note');
      assert.equal(input.bridge, bridge);
      return 'dispose-notes';
    } }),
  });
  const stickies = createStickiesPage({
    ui, window: params => params.id === 'pinned' && bridge,
    loadPage: async () => ({ mountStickies: input => {
      assert.deepEqual(input, { root, mode: 'window', ui, bridge });
      return 'dispose-window';
    } }),
  });
  assert.equal(await notes.mount({ root, signal, route: { view: 'editor', params: { id: 'selected-note' } } }), 'dispose-notes');
  assert.equal(await stickies.mount({ root, signal, route: { view: 'window', params: { id: 'pinned' } } }), 'dispose-window');
});
