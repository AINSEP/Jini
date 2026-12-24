import type { JSDOM } from 'jsdom';
import { act, createElement, useEffect, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { QuickNoteDetails, type NotesOperations, type NotesUi } from '../src/notes/react/index.js';
import { mergeNoteList, mergeNoteTags } from '../src/notes/react/merge-note-list.js';
import type { Note, NotesMutation } from '../src/notes/wire.js';

const { window } = await vi.hoisted(async () => {
  const { JSDOM: Dom } = await import('jsdom');
  const dom = new Dom('<!doctype html><body></body>', { url: 'https://example.test/' });
  // React reads the DOM globals when it is first imported.
  for (const name of ['window', 'document', 'navigator', 'location', 'HTMLElement', 'Node', 'Element'] as const) {
    Object.defineProperty(globalThis, name, { value: name === 'window' ? dom.window : dom.window[name], configurable: true, writable: true });
  }
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  return { window: dom.window as unknown as JSDOM['window'] };
});

it('keeps typed tags until they are saved, saves once for two presses, then follows the note again', async () => {
  let note: Note = { id: '00000000-0000-4000-8000-000000000001', title: 'Plan', body: '', tags: [], links: [], revision: 3, updatedAt: 0 };
  const sent: NotesMutation[] = [];
  let finish: (stored: Note) => void = () => {};
  const bridge = { get: async () => note, links: async () => [], backlinks: async () => [] } as unknown as NotesOperations;
  const ui = {
    useT: () => (text: string) => text,
    useNotesRead: ({ read }: { read: () => Promise<unknown> }) => {
      const [result, setResult] = useState<{ value: unknown }>();
      useEffect(() => { void read().then((value) => setResult({ value })); }, [read, note.revision]);
      return result;
    },
    // Settles only when the test says so, so the first save is still running when the second press lands.
    mutateNote: (input: NotesMutation) => { sent.push(input); return new Promise<Note>((resolve) => { finish = resolve; }); },
    notesError: ({ error }: { error: unknown }) => String(error),
    linkHref: () => '#/notes',
    IconButton: ({ label, onClick }: { label: string; onClick: () => void }) => createElement('button', { type: 'button', 'aria-label': label, onClick }),
    PageDialog: ({ children }: { children: ReactNode }) => createElement('div', null, children),
  } as unknown as NotesUi;
  const container = window.document.body.appendChild(window.document.createElement('div'));
  const root = createRoot(container);
  const show = () => act(async () => root.render(createElement(QuickNoteDetails, { ui, notes: bridge, id: note.id })));
  await show();
  await act(async () => container.querySelector<HTMLElement>('button[aria-label="Note links and tags"]')!.click());
  const tags = () => container.querySelector<HTMLInputElement>('form input')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(tags(), 'draft');
    tags().dispatchEvent(new window.Event('input', { bubbles: true }));
  });
  note = { ...note, body: 'More', revision: 4 };
  await show();
  expect(tags().value).toBe('draft');
  const press = () => container.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
  await act(async () => { press(); press(); });
  expect(sent).toMatchObject([{ revision: 4, body: 'More', tags: ['draft'] }]);
  await act(async () => finish({ ...note, tags: ['draft'], revision: 5 }));
  // The note on screen has not been read again yet: its old tags must not come back.
  expect(tags().value).toBe('draft');
  note = { ...note, tags: ['draft', 'added'], revision: 6 };
  await show();
  expect(tags().value).toBe('draft, added');
  // A tag added elsewhere while this one is being typed is saved along with it.
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(tags(), 'draft, mine');
    tags().dispatchEvent(new window.Event('input', { bubbles: true }));
  });
  note = { ...note, tags: ['draft', 'added', 'theirs'], revision: 7 };
  await show();
  await act(async () => press());
  expect(sent.at(-1)).toMatchObject({ revision: 7, tags: ['draft', 'mine', 'theirs'] });
  await act(async () => finish({ ...note, tags: ['draft', 'mine', 'theirs'], revision: 8 }));
  await act(async () => root.unmount());
});

it('keeps typed tags on screen, with the reason, when the note is deleted elsewhere', async () => {
  const note: Note = { id: '00000000-0000-4000-8000-000000000002', title: 'Plan', body: '', tags: [], links: [], revision: 3, updatedAt: 0 };
  let deleted = false;
  const bridge = {
    get: async () => { if (deleted) throw new Error('This note is unavailable.'); return note; },
    links: async () => [], backlinks: async () => [],
  } as unknown as NotesOperations;
  const ui = {
    useT: () => (text: string) => text,
    useNotesRead: ({ read }: { read: () => Promise<unknown> }) => {
      const [result, setResult] = useState<{ value?: unknown; error?: string }>();
      useEffect(() => { void read().then((value) => setResult({ value }), (error: Error) => setResult({ error: error.message })); }, [read, deleted]);
      return result;
    },
    linkHref: () => '#/notes',
    IconButton: ({ label, onClick }: { label: string; onClick: () => void }) => createElement('button', { type: 'button', 'aria-label': label, onClick }),
    PageDialog: ({ children }: { children: ReactNode }) => createElement('div', null, children),
  } as unknown as NotesUi;
  const container = window.document.body.appendChild(window.document.createElement('div'));
  const root = createRoot(container);
  const show = () => act(async () => root.render(createElement(QuickNoteDetails, { ui, notes: bridge, id: note.id })));
  await show();
  await act(async () => container.querySelector<HTMLElement>('button[aria-label="Note links and tags"]')!.click());
  const tags = () => container.querySelector<HTMLInputElement>('form input')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(tags(), 'draft');
    tags().dispatchEvent(new window.Event('input', { bubbles: true }));
  });
  deleted = true;
  await show();
  expect(tags().value).toBe('draft');
  expect(container.querySelector('[role="alert"]')?.textContent).toBe('This note is unavailable.');
  await act(async () => root.unmount());
});

it('merges the typed list with what the note gained and lost since the person started', () => {
  const merge = (base: string[], typed: string[], latest: string[]) => mergeNoteList({ base, typed, latest }, (tag) => tag);
  expect(merge(['a', 'b'], ['a', 'b', 'mine'], ['a', 'b', 'theirs'])).toEqual(['a', 'b', 'mine', 'theirs']);
  // Removed elsewhere stays removed, and so does what the person removed.
  expect(merge(['a', 'b'], ['a', 'b'], ['a'])).toEqual(['a']);
  expect(merge(['a', 'b'], ['a'], ['a', 'b'])).toEqual(['a']);
});

it('compares tags without their capitals, so retyping one does not bring back a removed tag', () => {
  expect(mergeNoteTags({ base: ['urgent', 'later'], typed: ['Urgent', 'later'], latest: ['later'] })).toEqual(['later']);
  expect(mergeNoteTags({ base: [], typed: ['Mine'], latest: ['mine'] })).toEqual(['Mine']);
});
