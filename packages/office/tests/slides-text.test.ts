import { randomUUID } from 'node:crypto';
import { createToolRegistry, type ToolRegistration } from '@jini-ai/core';
import { expect, it, vi } from 'vitest';
import { createMemoryDeckPersistence } from '../src/slides/memory.js';
import { createDeckStore } from '../src/slides/store.js';
import { registerSlidesTools } from '../src/slides/tools.js';
import { findText, replaceText } from '../src/slides/text-search.js';
import type { SlideContent } from '../src/slides/schema.js';

const slides: SlideContent[] = [
  { layout: 'title', title: 'Acme plan', notes: 'Say acme twice', subtitle: 'For Acme' },
  { layout: 'bullets', title: 'Goals', notes: '', bullets: ['Grow Acme', 'Hire'] },
  { layout: 'two-column', title: 'Split', notes: '', left: { heading: 'Acme', text: '' }, right: { heading: '', text: 'acme.' } },
  { layout: 'html', title: 'Designed', notes: '', section: 'Acme', footnote: '', chrome: true,
    html: '<style>.Acme{}</style><p class="Acme">Acme &amp; co</p>' },
];

function fixture() {
  const store = createDeckStore({
    storage: createMemoryDeckPersistence(), workspaceId: 'team', changed: vi.fn(), newId: randomUUID,
    sanitizer: { sanitizeSlide: content => content, sanitizeStyle: style => style },
  });
  const register = vi.fn((_entry: ToolRegistration) => {});
  registerSlidesTools({
    store, assets: { chart: vi.fn(), image: vi.fn(), authorize: vi.fn() }, documents: vi.fn(), renderer: { capture: vi.fn(), render: vi.fn() },
    exportFile: vi.fn(), navigate: vi.fn(), setWorkspace: vi.fn(), markups: { get: vi.fn(), save: vi.fn() },
    registry: { ...createToolRegistry({}), register }, policy: { authorize: () => 'allow' }, caller: () => ({ actor: 'agent' }),
  });
  const run = (id: string, input: unknown) => register.mock.calls.find(([entry]) => entry.descriptor.id === id)![0].handler({
    executionId: id, run: { id: 'run' }, principal: { id: 'user' }, signal: new AbortController().signal, input,
  }) as Promise<Record<string, any>>;
  return { store, run };
}

it('copies a whole deck with its theme under a new name, leaving the original', async () => {
  const { store, run } = fixture();
  const source = store.create({ title: 'Pitch', theme: 'midnight', slides });
  const copy = await run('deck.duplicate', { id: source.id, revision: source.revision });
  expect(copy).toMatchObject({ title: 'Pitch copy', theme: 'midnight' });
  expect(store.get({ id: copy.id! }).slides.map(slide => slide.content)).toEqual(slides);
  expect(copy.id).not.toBe(source.id);
  expect(store.get({ id: source.id }).revision).toBe(source.revision);
  const named = await run('deck.duplicate', { id: source.id, revision: source.revision, title: 'Second' });
  expect(named.title).toBe('Second');
});

it('finds text in every field but never inside HTML tags or styles', async () => {
  const { store, run } = fixture();
  const deck = store.create({ title: 'Pitch', slides });
  const found = await run('deck.find', { id: deck.id, find: 'acme' });
  expect(found.total).toBe(8);
  expect(found.matches.map((match: { slide: number; field: string }) => `${match.slide} ${match.field}`)).toEqual([
    '1 title', '1 notes', '1 subtitle', '2 bullet 1', '3 left heading', '3 right text', '4 html', '4 section']);
  expect((await run('deck.find', { id: deck.id, find: 'acme', matchCase: true })).total).toBe(2);
});

it('replaces visible text everywhere as one undoable edit', async () => {
  const { store, run } = fixture();
  const deck = store.create({ title: 'Pitch', slides });
  const reply = await run('deck.replace_text', { id: deck.id, revision: deck.revision, find: 'Acme', replace: 'A<B' });
  expect(reply.replaced).toBe(8);
  const saved = store.get({ id: deck.id });
  expect(saved.slides[0]!.content).toMatchObject({ title: 'A<B plan', notes: 'Say A<B twice' });
  expect(saved.slides[3]!.content).toMatchObject({ html: '<style>.Acme{}</style><p class="Acme">A&lt;B &amp; co</p>', section: 'A<B' });
  const undone = store.edit({ type: 'undo', id: deck.id, revision: saved.revision });
  expect(undone.slides.map(slide => slide.content)).toEqual(slides);
});

it('matches an ampersand written as an entity in HTML slides', () => {
  const draft = { title: 'x', theme: 'paper' as const, slides: [{ id: 'a', content: slides[3]! }] };
  expect(findText(draft, { find: '& co' }).map(match => match.field)).toEqual(['html']);
  expect(replaceText(draft, { find: '& co', replace: '+ co' }).replaced).toBe(1);
});

it('says what to do when nothing matches or a field would overflow', async () => {
  const { store, run } = fixture();
  const deck = store.create({ title: 'Pitch', slides });
  await expect(run('deck.replace_text', { id: deck.id, revision: deck.revision, find: 'zebra', replace: 'x' }))
    .rejects.toThrow('No slide text matches "zebra"');
  await expect(run('deck.replace_text', { id: deck.id, revision: deck.revision, find: 'Goals', replace: 'g'.repeat(200) }))
    .rejects.toThrow('too long');
  expect(store.get({ id: deck.id }).revision).toBe(deck.revision);
});
