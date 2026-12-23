import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { mountEditor } from '../../../office/dist/docs/tiptap.js';

test('mounts the optional TipTap editor and applies revision-checked formatted updates', async t => {
  const { window } = new JSDOM('<main></main>', { pretendToBeVisual: true });
  const names = ['window', 'document', 'DOMParser', 'Node', 'Element', 'HTMLElement', 'MutationObserver', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame'];
  for (const name of names) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    const value = window[name];
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else delete globalThis[name];
    });
  }
  const root = document.querySelector('main');
  const edits = [];
  const editor = mountEditor({
    root,
    html: '<h1>Report</h1><p>Draft</p>',
    label: 'Report content',
    translate: text => text === 'Page view' ? 'Page layout' : text,
    onChange: content => edits.push(content),
    onSelection() {},
  });
  try {
    const initial = editor.read();
    assert.equal(initial.html, '<h1>Report</h1><p>Draft</p>');
    assert.equal(editor.update(initial.revision + 1, '<p>Wrong version</p>'), false);
    assert.equal(editor.update(initial.revision, '<h1>Report</h1><p><strong>Revised</strong></p>'), true);
    assert.equal(editor.read().revision, initial.revision + 1);
    assert.deepEqual(edits, ['<h1>Report</h1><p><strong>Revised</strong></p>']);
    assert.equal(document.querySelector('style'), null);
    assert.equal(root.querySelector('[aria-label="Page layout"]').getAttribute('aria-pressed'), 'true');
  } finally {
    editor.destroy();
    await new Promise(resolve => window.requestAnimationFrame(resolve));
    // React finishes unmounting in a later immediate, which still reads the globals removed below.
    await new Promise(resolve => setTimeout(resolve));
    await new Promise(resolve => setImmediate(resolve));
    window.close();
  }
});
