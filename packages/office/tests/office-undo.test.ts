import { expect, it, vi } from 'vitest';
import { withOfficeUndo, type OfficeUndoPort } from '../src/storage.js';
import { createWorkbookPort, type WorkbookPort, type WorkbookRef, type WorkbookRow } from '../src/spreadsheets.js';
import type { DocPort, DocRef, EditorTarget } from '../src/docs.js';
import type { DeckPort } from '../src/slides.js';
import { createMemoryUnitOfWork } from '../src/testing.js';

function fixture() {
  const store = createMemoryUnitOfWork<{ spreadsheets: WorkbookRow }>().store('spreadsheets');
  const original = createWorkbookPort(store);
  const changes: Parameters<OfficeUndoPort<WorkbookPort>['record']>[0][] = [];
  const book = withOfficeUndo(original, { record: change => changes.push(change) });
  const ref = 'sheet' as WorkbookRef;
  const edit = (expectedRevision: number, value: number) => book.edit({ ref, expectedRevision,
    patch: { op: 'sheet.set_range', range: 'A1', values: [[value]] } });
  return { book, ref, edit, changes, original };
}

it('lets the host replay consecutive edits backwards without recording the replays', async () => {
  const { book, ref, edit, changes } = fixture();
  await book.create({ ref, title: 'Book' });
  await edit(1, 1);
  await edit(2, 2);
  await edit(3, 2);
  await expect(edit(1, 4)).rejects.toMatchObject({ code: 'stale-revision' });
  expect(changes.map(change => change.revision)).toEqual([2, 3]);
  await expect(changes[0]!.undo()).rejects.toMatchObject({ code: 'stale-revision' });
  await changes[1]!.undo();
  expect((await book.readRange({ ref, range: 'A1' })).values).toEqual([[1]]);
  await changes[0]!.undo();
  expect((await book.readRange({ ref, range: 'A1' })).values).toEqual([[null]]);
  await expect(changes[0]!.undo()).rejects.toMatchObject({ code: 'stale-revision' });
  expect(changes).toHaveLength(2);
});

it('keeps the underlying revision guard for changes outside the wrapped port', async () => {
  const { book, original, ref, edit, changes } = fixture();
  await book.create({ ref, title: 'Book' });
  await edit(1, 1);
  await original.edit({ ref, expectedRevision: 2, patch: { op: 'sheet.set_range', range: 'A1', values: [[3]] } });
  await expect(changes[0]!.undo()).rejects.toMatchObject({ code: 'stale-revision' });
});

it('routes document replay to the same editor node', async () => {
  const target: EditorTarget = { ref: 'doc' as DocRef, node: 'one' as EditorTarget['node'] & string };
  const undo = vi.fn(async () => ({ revision: 3 }));
  const docs = { edit: async () => ({ revision: 2 }), undo } as unknown as DocPort;
  const record = vi.fn<OfficeUndoPort<DocPort>['record']>();
  await withOfficeUndo(docs, { record }).edit({ ...target, expectedRevision: 1, patch: { op: 'doc.edit', html: 'Text' } });
  await record.mock.calls[0]![0].undo();
  expect(undo).toHaveBeenCalledWith({ ...target, expectedRevision: 2 });
});

it('accepts the slide editor port without changing its other operations', async () => {
  const list = vi.fn(async () => ({ items: [], nextOffset: null }));
  const slides = withOfficeUndo({ list } as unknown as DeckPort, { record: vi.fn() });
  await slides.list();
  expect(list).toHaveBeenCalledOnce();
});

it('replays a saved deck rename through its own history', async () => {
  const { createDeckPort, createDeckStore, createMemoryDeckPersistence } = await import('../src/slides.js');
  const { sanitizeSlide, sanitizeStyle } = await import('../src/slides/html.js');
  const store = createDeckStore({ storage: createMemoryDeckPersistence(), newId: () => crypto.randomUUID(),
    changed: () => {}, sanitizer: { sanitizeSlide, sanitizeStyle } });
  const record = vi.fn<OfficeUndoPort<DeckPort>['record']>();
  const slides = withOfficeUndo(createDeckPort({ store }), { record });
  const deck = await slides.create({ title: 'First', slides: [{ title: 'Title', layout: 'html', html: '<p>Draft</p>' }] });
  await slides.edit({ type: 'rename', ref: deck.ref, expectedRevision: deck.revision, title: 'Next' });
  await record.mock.calls[0]![0].undo();
  expect((await slides.get({ ref: deck.ref })).title).toBe('First');
  expect(record).toHaveBeenCalledOnce();
});
