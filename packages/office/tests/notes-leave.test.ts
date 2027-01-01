import type { JSDOM } from 'jsdom';
import { act, createElement, useEffect, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NotesPage, type NotesOperations, type NotesUi } from '../src/notes/react/index.js';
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

const stored: Note = { id: '00000000-0000-4000-8000-000000000001', title: 'Plan', body: '', tags: [], links: [], revision: 3, updatedAt: 0 };

function host(fail?: Error) {
  let route: string | undefined;
  const sent: NotesMutation[] = [];
  const bridge = {
    get: async () => stored, search: async () => ({ notes: [], truncated: false }), links: async () => [], backlinks: async () => [],
  } as unknown as NotesOperations;
  const nothing = () => null;
  const ui = {
    useT: () => (text: string) => text,
    useI18n: () => ({ locale: 'en', t: (text: string) => text }),
    useNotesRead: ({ read }: { read: () => Promise<unknown> }) => {
      const [result, setResult] = useState<{ value: unknown }>();
      useEffect(() => { void read().then((value) => setResult({ value })); }, [read]);
      return result;
    },
    useImageSource: () => undefined,
    useRecordId: () => route,
    mutateNote: async (input: NotesMutation) => {
      sent.push(input);
      if (fail) throw fail;
      return { ...stored, revision: stored.revision + 1 };
    },
    notesError: ({ error }: { error: unknown }) => (error as Error).message,
    pageEntity: () => ({}),
    navigate: () => {},
    linkHref: () => '#/notes',
    RichTextEditor: nothing, Glyph: nothing, IconButton: nothing, EmptyState: nothing, WorkspaceConfirmation: nothing,
    PageHeading: ({ actions }: { actions?: ReactNode }) => createElement('header', null, actions),
  } as unknown as NotesUi;
  return { ui, bridge, sent, open: (id?: string) => { route = id; } };
}

let root: Root;
let container: HTMLElement;
beforeEach(() => {
  container = window.document.body.appendChild(window.document.createElement('div'));
  root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });

const show = ({ ui, bridge }: ReturnType<typeof host>) => act(async () => root.render(createElement(NotesPage, { ui, bridge })));
const click = (label: string) => act(async () => {
  const button = [...container.querySelectorAll<HTMLElement>('button, a')]
    .find((node) => node.textContent === label || node.getAttribute('aria-label') === label);
  button!.click();
});
const titleInput = () => container.querySelector<HTMLInputElement>('input[maxlength="160"]')!;
const type = (value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(titleInput(), value);
  titleInput().dispatchEvent(new window.Event('input', { bubbles: true }));
});

it('saves a changed open note against its revision when it is left', async () => {
  const fake = host();
  fake.open(stored.id);
  await show(fake);
  await type('Plan B');
  fake.open(undefined);
  await show(fake);
  expect(fake.sent).toMatchObject([{ operation: 'update', id: stored.id, revision: 3, title: 'Plan B' }]);
});

it('creates a new note on Back only when something was typed', async () => {
  const fake = host();
  await show(fake);
  await click('New note');
  await click('Back to notes');
  expect(fake.sent).toEqual([]);
  await click('New note');
  await type('Kept');
  await click('Back to notes');
  expect(fake.sent).toMatchObject([{ operation: 'create', title: 'Kept' }]);
});

it('keeps the text and shows the reason when the save on leaving fails', async () => {
  const fake = host(new Error('Disk is full.'));
  await show(fake);
  await click('New note');
  await type('Kept');
  await click('Back to notes');
  expect(container.querySelector('[role="alert"]')!.textContent).toContain('Kept: Your last note changes were not saved. Disk is full.');
  const actions = container.querySelectorAll('[role="alert"] button');
  expect([...actions].map(button => button.getAttribute('aria-label'))).toEqual(['Open unsaved draft Kept', 'Discard unsaved draft Kept']);
  await click('Open unsaved draft');
  expect(titleInput().value).toBe('Kept');
});

const reopenPage = async (fake: ReturnType<typeof host>) => {
  await act(async () => root.unmount());
  root = createRoot(container);
  await show(fake);
};

it('keeps a failed draft after the whole page is gone, and again when it fails again', async () => {
  const fake = host(new Error('Disk is full.'));
  await show(fake);
  await click('New note');
  await type('Kept');
  await reopenPage(fake);
  await click('Open unsaved draft');
  expect(titleInput().value).toBe('Kept');
  await reopenPage(fake);
  await click('Open unsaved draft');
  expect(titleInput().value).toBe('Kept');
});

it('lets the host save a changed note for a closing window', async () => {
  const fake = host();
  let guard!: Parameters<NonNullable<NotesUi['guardClose']>>[0];
  fake.ui.guardClose = (next) => { guard = next; return () => {}; };
  await show(fake);
  await click('New note');
  expect(guard.unsaved()).toBe(false);
  await type('Kept');
  expect(guard.unsaved()).toBe(true);
  await act(async () => { await guard.save(); });
  expect(fake.sent).toMatchObject([{ operation: 'create', title: 'Kept' }]);
});

it('hints at the first note in an empty library, and says when the list was cut', async () => {
  const fake = host();
  const ui: NotesUi = { ...fake.ui,
    useI18n: () => ({ locale: 'en', t: (text, vars) => text.replace('{count}', String(vars?.['count'])) }),
    EmptyState: ({ title, hint }) => createElement('p', null, title, ' ', hint),
  };
  await show({ ...fake, ui });
  await vi.waitFor(() => expect(container.textContent).toContain('No notes found Choose New note to write your first one.'));
  await show({ ...fake, ui, bridge: { ...fake.bridge, search: async () => ({ notes: [stored], truncated: true }) } });
  await vi.waitFor(() => expect(container.querySelector('[role="status"]')?.textContent)
    .toBe('Notes shown: 1. Search with more specific words to find the others.'));
});
