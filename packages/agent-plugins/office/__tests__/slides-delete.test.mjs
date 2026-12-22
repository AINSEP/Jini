import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { mountOffice } from '../ui/office.mjs';

test('passes host delete and approval callbacks to the Slides adapter', async t => {
  const { window } = new JSDOM('<section></section>');
  t.after(() => window.close());
  const deleteDeck = async () => {};
  const onRequestDelete = async () => true;
  const contexts = [];
  const office = mountOffice({ root: window.document.querySelector('section') }, {
    deleteDeck,
    onRequestDelete,
    initial: { piece: 'slides' },
    loaders: { slides: async () => ({ mount: context => { contexts.push(context); } }) },
  });
  t.after(office.destroy);
  await office.ready;
  assert.deepEqual(contexts.map(context => [context.deleteDeck, context.onRequestDelete]),
    [[deleteDeck, onRequestDelete]]);
});
