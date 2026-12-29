import { readFile } from 'node:fs/promises';
import type { JSDOM } from 'jsdom';
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { blankSlide, deckStyle, defaultDeckStyle, slidesHash, type DeckRequest, type DecksBridge, type SlideDeck } from '../src/slides.js';
import {
  createDocumentsUi, DeckEditor, DeckExportMenu, DeckFilmstrip, DeckInspector, DeckStatus, DeckToolbar, SlidesPage,
  useDeckEditor, type DeckActionId, type DeckEditorApi, type DocumentsUi, type OfficeBridge, type SlideSorterProps,
} from '../src/slides/react/index.js';
import { replaceText } from '../src/slides/text-search.js';
import { SlideCodeField } from '../src/slides/react/SlideCodeField.js';

const { window } = await vi.hoisted(async () => {
  const { JSDOM: Dom } = await import('jsdom');
  const dom = new Dom('<!doctype html><body></body>', { url: 'https://example.test/', pretendToBeVisual: true });
  // React reads the DOM globals when it is first imported.
  for (const name of ['window', 'document', 'navigator', 'location', 'HTMLElement', 'HTMLButtonElement', 'Node', 'Element', 'MutationObserver'] as const) {
    Object.defineProperty(globalThis, name, { value: name === 'window' ? dom.window : dom.window[name], configurable: true, writable: true });
  }
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window) });
  dom.window.HTMLCanvasElement.prototype.getContext = () => null;
  // jsdom has no modal dialogs.
  dom.window.HTMLDialogElement.prototype.showModal = function showModal() { this.setAttribute('open', ''); };
  return { window: dom.window as unknown as JSDOM['window'] };
});

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const makeDeck = (id: number, titles: string[]): SlideDeck => ({
  id: uuid(id), revision: 1, title: `Deck ${id}`, theme: 'paper', canUndo: true,
  slides: titles.map((title, index) => ({ id: uuid(id * 100 + index), content: blankSlide('bullets', title) })),
});

function changedSlides(deck: SlideDeck, input: DeckRequest, newId: () => string) {
  const slides = [...deck.slides];
  switch (input.type) {
    case 'add_slide': {
      const after = slides.findIndex(({ id }) => id === input.afterSlideId);
      slides.splice(after + 1, 0, { id: newId(), content: input.slide });
      break;
    }
    case 'duplicate_slide': {
      const at = slides.findIndex(({ id }) => id === input.slideId);
      slides.splice(at + 1, 0, { id: newId(), content: slides[at]!.content });
      break;
    }
    case 'remove_slide':
      slides.splice(slides.findIndex(({ id }) => id === input.slideId), 1);
      break;
    case 'move_slide': {
      const at = slides.findIndex(({ id }) => id === input.slideId);
      slides.splice(at + (input.direction === 'up' ? -1 : 1), 0, ...slides.splice(at, 1));
      break;
    }
    case 'move_to': {
      const at = slides.findIndex(({ id }) => id === input.slideId);
      slides.splice(input.position - 1, 0, ...slides.splice(at, 1));
      break;
    }
  }
  return slides;
}

function fakeCopy(input: Extract<DeckRequest, { type: 'create' }>): SlideDeck {
  return { ...makeDeck(3, []), title: input.title, theme: input.theme ?? 'paper',
    ...(input.style && { style: deckStyle.parse({ ...defaultDeckStyle, ...input.style }) }),
    slides: input.slides?.map((content, index) => ({ id: uuid(300 + index), content })) ?? [] };
}

function fakeHost(overrides: Partial<DocumentsUi> = {}) {
  const decks = new Map([makeDeck(1, ['One', 'Two', 'Three']), makeDeck(2, ['Other'])].map((deck) => [deck.id, deck]));
  const requests: Array<Record<string, unknown>> = [];
  const downloads: string[] = [];
  let added = 0;
  const beforeReplacement = new Map<string, SlideDeck>();
  const history = new Map<string, SlideDeck[]>();
  const failing = new Set<string>();
  const saveFake = (deck: SlideDeck, input: DeckRequest): SlideDeck => {
    const revision = deck.revision + 1;
    switch (input.type) {
      case 'restore': return { ...history.get(deck.id)![input.version]!, revision };
      case 'replace_text':
        beforeReplacement.set(deck.id, deck);
        return { ...deck, slides: replaceText(deck, input).slides, revision, canUndo: true };
      case 'undo': return { ...(beforeReplacement.get(deck.id) ?? deck), revision };
      default: return { ...deck, slides: changedSlides(deck, input, () => uuid(900 + added++)), revision };
    }
  };
  const request = async (input: DeckRequest) => {
    requests.push(input);
    if (input.type === 'list') return [];
    if (input.type === 'export') return { bytes: [1], name: `deck.${input.format}` };
    if (failing.has(input.type)) throw new Error('nope');
    // Rendering an HTML deck can issue a preview read as soon as it opens.
    if (input.type === 'preview') return '<p>Preview</p>';
    if (input.type === 'create') {
      const copy = fakeCopy(input);
      decks.set(copy.id, copy);
      return copy;
    }
    if (!('id' in input)) throw new Error('The fixture requires a deck request.');
    const deck = decks.get(input.id)!;
    if (input.type === 'history') return (history.get(deck.id) ?? []).map(({ title, slides }) => ({
      title, slides: slides.map(({ id, content: { title, layout, notes } }) => ({ id, title, layout, notes })),
    }));
    const next = saveFake(deck, input);
    decks.set(next.id, next);
    return next;
  };
  const bridge: DecksBridge = { request: request as never, onChanged: () => () => {} };
  const invoke = async (_tool: string, input: object) => decks.get((input as { id: string }).id);
  const ui = createDocumentsUi({ decks: bridge, invoke }, {
    overrides: { deliverDownload: (_blob, name) => downloads.push(name), ...overrides },
  });
  return { ui, bridge: { decks: bridge } as OfficeBridge, requests, downloads, failing, decks, history };
}

let host: HTMLElement;
let root: Root;
beforeEach(async () => {
  window.history.replaceState(null, '', '/');
  host = document.body.appendChild(document.createElement('main'));
  root = createRoot(host);
  await settle();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
async function render(node: ReactNode) {
  await act(async () => root.render(node));
  await settle();
}
type Host = ReturnType<typeof fakeHost>;
const editor = ({ ui, bridge }: Pick<Host, 'ui' | 'bridge'>, children?: ReactNode, deck = 1) =>
  createElement(DeckEditor, { ui, bridge, id: uuid(deck), children });

const button = (name: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!;
const buttonNames = (scope: string) => [...host.querySelectorAll(`${scope} button`)].map((item) => item.getAttribute('aria-label'));
const thumbnails = () => [...host.querySelectorAll<HTMLButtonElement>('.jini-office-slide-thumbnail')];
async function press(target: HTMLElement) {
  await act(async () => { target.focus(); target.click(); });
  await settle();
}
async function key(name: string) {
  await act(async () => { document.activeElement!.dispatchEvent(new window.KeyboardEvent('keydown', { key: name, bubbles: true })); });
}
async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
}
const titleInput = () => host.querySelector<HTMLInputElement>('.jini-office-slide-inspector input')!;
const menuItems = () => [...host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
function Probe({ into }: { into: { current?: DeckEditorApi } }) {
  into.current = useDeckEditor();
  return null;
}

it('draws every default command as a named icon button without visible text', async () => {
  await render(editor(fakeHost()));
  // The menu row's menus are the only buttons that show their name as text.
  const menus = [...host.querySelectorAll('.jini-office-chrome-menu-row .jini-office-chrome-text')];
  expect(menus.map((menu) => menu.textContent)).toEqual(['File', 'Edit', 'View', 'Insert', 'Slide', 'Tools', 'Help']);
  // The unseen buttons laid over the slide's words are not commands.
  const targets = [...host.querySelectorAll('button.jini-office-slide-typing-target')];
  expect(targets.map((target) => [target.getAttribute('aria-label'), target.textContent])).toEqual([['Edit Slide title', '']]);
  const controls = [...host.querySelectorAll('button:not(.jini-office-slide-thumbnail, .jini-office-chrome-text, .jini-office-slide-typing-target)')];
  expect(controls.map((control) => control.getAttribute('aria-label'))).toEqual([
    'Rename', 'Slide details', 'Undo', 'Full screen', 'Present', 'Export', 'Add slide', 'Move up', 'Move down', 'Duplicate slide', 'Remove slide',
  ]);
  expect([...host.querySelectorAll('.jini-office-slide-toolbar .is-primary')]).toEqual([button('Present')]);
  for (const control of controls) {
    expect(control.textContent).toBe('');
    expect(control.querySelector('svg')).not.toBeNull();
    expect(control.getAttribute('title')).toBe(control.getAttribute('aria-label'));
  }
});

it('sends the same requests for each slide command', async () => {
  const fake = fakeHost();
  await render(editor(fake));
  const deck = uuid(1);
  await press(button('Move down'));
  await press(button('Move up'));
  await press(button('Add slide'));
  await press(button('Duplicate slide'));
  await press(button('Remove slide'));
  await press(button('Undo'));
  expect(fake.requests).toMatchObject([
    { type: 'move_slide', id: deck, revision: 1, slideId: uuid(100), direction: 'down' },
    { type: 'move_slide', id: deck, revision: 2, slideId: uuid(100), direction: 'up' },
    { type: 'add_slide', id: deck, revision: 3, afterSlideId: uuid(100), slide: blankSlide('bullets') },
    { type: 'duplicate_slide', id: deck, revision: 4, slideId: uuid(900) },
    { type: 'remove_slide', id: deck, revision: 5, slideId: uuid(901) },
    { type: 'undo', id: deck, revision: 6 },
  ]);
});

it('keeps a moved slide current when no thumbnail was picked', async () => {
  await render(editor(fakeHost()));
  await press(button('Move down'));
  expect(thumbnails()[1]!.getAttribute('aria-current')).toBe('step');
  expect(titleInput().value).toBe('One');
});

it('opens the export menu from the keyboard, closes it and returns focus', async () => {
  const fake = fakeHost();
  await render(editor(fake));
  await press(button('Export'));
  expect(menuItems().map((item) => item.textContent)).toEqual(['PPTX', 'PDF', 'PNG of this slide']);
  expect(document.activeElement).toBe(menuItems()[0]);
  await key('ArrowUp');
  expect(document.activeElement).toBe(menuItems()[2]);
  await key('ArrowDown');
  expect(document.activeElement).toBe(menuItems()[0]);
  await key('Escape');
  expect(menuItems()).toEqual([]);
  expect(document.activeElement).toBe(button('Export'));
  await press(button('Export'));
  await act(async () => { document.body.dispatchEvent(new window.Event('pointerdown', { bubbles: true })); });
  expect(menuItems()).toEqual([]);
});

it.each([[0, 'pptx'], [1, 'pdf'], [2, 'png']] as const)('exports menu entry %i as %s', async (index, format) => {
  const fake = fakeHost();
  await render(editor(fake));
  await press(thumbnails()[1]!);
  await press(button('Export'));
  await press(menuItems()[index]!);
  await vi.dynamicImportSettled();
  await vi.waitFor(() => expect(fake.downloads).toEqual([`deck.${format}`]));
  await settle();
  expect(fake.requests).toMatchObject([{ type: 'export', id: uuid(1), revision: 1, format }]);
  expect(fake.requests[0]!.slideId).toBe(format === 'png' ? uuid(101) : undefined);
  expect(document.activeElement).toBe(button('Export'));
});

it('keeps the draft when a host re-renders its inline arrangement', async () => {
  const fake = fakeHost();
  const clicked = vi.fn();
  const layout = (note: string) => editor(fake, [
    createElement(DeckToolbar, { key: 'bar', children: createElement('button', { type: 'button', onClick: clicked }, note) }),
    createElement(DeckInspector, { key: 'side', children: createElement(DeckStatus) }),
  ]);
  await render(layout('Share'));
  expect(host.querySelector('.jini-office-slide-filmstrip')).toBeNull();
  await type(titleInput(), 'Unsaved');
  await render(layout('Share now'));
  expect(titleInput().value).toBe('Unsaved');
  await press([...host.querySelectorAll('button')].find((item) => item.textContent === 'Share now')!);
  expect(clicked).toHaveBeenCalledOnce();
});

it('orders toolbar buttons and menu entries, ignoring unknown, repeated and unavailable ids', async () => {
  const buttons = ['present', 'nonsense', 'undo', 'present', 'deleteDeck'] as DeckActionId[];
  await render(editor(fakeHost(), createElement(DeckToolbar, { buttons, menu: ['exportPdf', 'duplicateSlide', 'exportPdf'] })));
  expect(buttonNames('.jini-office-slide-toolbar .jini-office-slide-actions')).toEqual(['Present', 'Undo', 'More actions']);
  await press(button('More actions'));
  expect(menuItems().map((item) => item.textContent)).toEqual(['PDF', 'Duplicate slide']);
});

it('refuses actions called directly while a draft is open', async () => {
  const fake = fakeHost();
  const api: { current?: DeckEditorApi } = {};
  await render(editor(fake, [createElement(Probe, { key: 'probe', into: api }), createElement(DeckExportMenu, { key: 'menu' })]));
  const kept = api.current!.actions;
  await act(async () => api.current!.editSlide(blankSlide('bullets', 'Changed')));
  expect(api.current!.canRun('removeSlide')).toBe(false);
  await act(async () => {
    for (const action of Object.values(kept)) if (action !== kept.fullscreen && action !== kept.undo) await action();
  });
  expect(fake.requests).toEqual([]);
  expect(api.current!.draft).toMatchObject({ content: { title: 'Changed' }, stale: false });
  // Undo is the one command a draft allows: it takes back the edit and writes nothing.
  await act(async () => { await kept.undo(); });
  expect(api.current!.draft).toBeUndefined();
  expect(fake.requests).toEqual([]);
});

it('runs one action at a time', async () => {
  const fake = fakeHost();
  const api: { current?: DeckEditorApi } = {};
  await render(editor(fake, createElement(Probe, { into: api })));
  await act(async () => { await Promise.all([api.current!.actions.addSlide(), api.current!.actions.removeSlide()]); });
  expect(fake.requests.map(({ type }) => type)).toEqual(['add_slide']);
});

it('starts a different deck without the previous draft or selection', async () => {
  const fake = fakeHost();
  await render(editor(fake));
  await press(thumbnails()[1]!);
  await type(titleInput(), 'Unsaved');
  await render(editor(fake, undefined, 2));
  await render(editor(fake));
  expect(titleInput().value).toBe('One');
  expect(thumbnails()[0]!.getAttribute('aria-current')).toBe('step');
});

it('moves focus to the current slide when the pressed button becomes disabled', async () => {
  const fake = fakeHost();
  await render(editor(fake));
  await press(button('Remove slide'));
  expect(document.activeElement).toBe(button('Remove slide'));
  await press(button('Remove slide'));
  expect(button('Remove slide').disabled).toBe(true);
  expect(document.activeElement).toBe(thumbnails()[0]);
});

it('keeps the host’s own controls and their icon names', async () => {
  const icons: string[] = [];
  const toggle = vi.fn();
  const fake = fakeHost({
    IconButton: ({ label, icon, ...props }) => {
      icons.push(icon);
      return createElement('button', { ...props, 'aria-label': label }, 'host');
    },
    Glyph: ({ name }) => { icons.push(name); return null; },
    useFullscreen: () => ({ fullscreen: true, toggle }),
  });
  await render(editor(fake));
  expect(new Set(icons)).toEqual(new Set(['arrow-left-line', 'edit-line', 'arrow-go-back-line', 'fullscreen-exit-line', 'play-line',
    'more-2-line', 'add-line', 'arrow-up-line', 'arrow-down-line', 'file-copy-line', 'delete-bin-line', 'file-text-line']));
  await press(button('Exit full screen'));
  expect(toggle).toHaveBeenCalledOnce();
});

it('deletes through the toolbar only after the host approves', async () => {
  const fake = fakeHost();
  const deleteDeck = vi.fn(async () => {});
  const onRequestDelete = vi.fn(async () => true);
  window.location.hash = slidesHash(uuid(1));
  await render(createElement(SlidesPage, { ui: fake.ui, bridge: { ...fake.bridge, deleteDeck }, onRequestDelete }));
  await press(button('More actions'));
  await press(menuItems().find((item) => item.textContent === 'Delete deck')!);
  expect(onRequestDelete).toHaveBeenCalledOnce();
  expect(deleteDeck.mock.calls).toEqual([[{ deckId: uuid(1), expectedRevision: 1 }]]);
});

it('lets SlidesPage show a host arrangement', async () => {
  const fake = fakeHost();
  window.location.hash = slidesHash(uuid(1));
  await render(createElement(SlidesPage, { ui: fake.ui, bridge: fake.bridge, editor: createElement(DeckFilmstrip) }));
  expect(host.querySelector('.jini-office-slide-toolbar')).toBeNull();
  expect(thumbnails()).toHaveLength(3);
});

it('replaces an old deck ID with its slug while keeping the presenter route and history state', async () => {
  const fake = fakeHost();
  const id = uuid(1);
  const legacy = `${slidesHash(id)}/present/audience/${uuid(100)}?view=full`;
  fake.decks.set(id, { ...fake.decks.get(id)!, slug: 'launch-plan' });
  window.history.replaceState({ fromList: true }, '', legacy);
  const entries = window.history.length;
  await render(createElement(SlidesPage, { ui: fake.ui, bridge: fake.bridge }));
  expect(window.location.hash).toBe(`${slidesHash('launch-plan')}/present/audience/${uuid(100)}?view=full`);
  expect(window.history.state).toEqual({ fromList: true });
  expect(window.history.length).toBe(entries);
  expect(host.querySelector('dialog')).not.toBeNull();
});

it('explains useDeckEditor outside DeckEditor', async () => {
  const report = vi.spyOn(console, 'error').mockImplementation(() => {});
  const failing = createRoot(document.createElement('div'), { onUncaughtError: () => {} });
  const errors: unknown[] = [];
  function Outside() {
    try { useDeckEditor(); } catch (error) { errors.push(error); }
    return null;
  }
  await act(async () => failing.render(createElement(Outside)));
  expect(String(errors[0])).toContain('inside <DeckEditor>');
  await act(async () => failing.unmount());
  report.mockRestore();
});

it('presents with one exit, named controls and the slide focused', async () => {
  const fake = fakeHost();
  await render(editor(fake));
  button('Present').focus();
  const presenting = createElement(DeckEditor, { ui: fake.ui, bridge: fake.bridge, id: uuid(1),
    presentation: { slideId: uuid(100), mode: 'presenter' } });
  await render(presenting);
  const dialog = host.querySelector('dialog')!;
  const control = (name: string) => dialog.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!;
  const position = () => dialog.querySelector('[aria-live="polite"]')!.textContent;
  expect([...dialog.querySelectorAll('button')].map((item) => item.getAttribute('aria-label')))
    .toEqual(['Previous', 'Next', 'Audience view', 'Full screen', 'Exit presentation']);
  expect(document.activeElement).toBe(dialog.querySelector('[aria-label="Current slide"]'));
  await key(' ');
  expect(position()).toBe('2 / 3');
  await press(control('Next'));
  expect(position()).toBe('3 / 3');
  await press(control('Previous'));
  expect(position()).toBe('2 / 3');
  await press(control('Full screen'));
  expect(control('Exit full screen')).not.toBeNull();
  await press(control('Exit presentation'));
  expect(window.location.hash).toBe(slidesHash(uuid(1)));
  await render(editor(fake));
  expect(document.activeElement).toBe(button('Present'));
});

it('closes the New deck pop-up from its named X button', async () => {
  await render(slidesPage(fakeHost()));
  expect(button('New deck').textContent).toBe('');
  expect(button('New deck').title).toBe('New deck');
  expect(button('New deck').querySelector('svg')).not.toBeNull();
  await press(button('New deck'));
  const close = host.querySelector('dialog')!.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!;
  expect(close.textContent).toBe('');
  expect(close.querySelector('svg')).not.toBeNull();
  await press(close);
  expect(host.querySelector('dialog')).toBeNull();
});

it('opens rename beside the editor without a modal', async () => {
  await render(editor(fakeHost()));
  await press(button('Rename'));
  const form = host.querySelector('aside[aria-label="Rename deck"] form');
  expect(form?.querySelector('input')?.value).toBe('Deck 1');
  expect(host.querySelector('dialog')).toBeNull();
});

it('closes the rename panel on Escape and returns focus to its button', async () => {
  await render(editor(fakeHost()));
  await press(button('Rename'));
  expect(document.activeElement).toBe(host.querySelector('aside input'));
  await key('Escape');
  expect(host.querySelector('aside[aria-label="Rename deck"]')).toBeNull();
  expect(document.activeElement).toBe(button('Rename'));
});

it('keeps one side panel open at a time', async () => {
  // An HTML deck measures its slides, and jsdom has neither observer.
  const observer = class { observe() {} unobserve() {} disconnect() {} };
  vi.stubGlobal('ResizeObserver', observer);
  vi.stubGlobal('IntersectionObserver', observer);
  const fake = fakeHost();
  // Only an HTML deck has a style guide button.
  fake.decks.set(uuid(1), { ...fake.decks.get(uuid(1))!, style: defaultDeckStyle });
  await render(editor(fake));
  await press(button('Rename'));
  await press(button('Style guide'));
  expect(host.querySelectorAll('aside.jini-office-slide-side-form')).toHaveLength(1);
  expect(host.querySelector('aside[aria-label="Deck style guide"]')).not.toBeNull();
  await press(button('Rename'));
  expect(host.querySelectorAll('aside.jini-office-slide-side-form')).toHaveLength(1);
  expect(host.querySelector('aside[aria-label="Rename deck"]')).not.toBeNull();
});

/** Stands in for a drag: one button per drop of an item at a position. */
function FakeSorter({ label, disabled, items, onMove, renderItem }: SlideSorterProps) {
  return createElement('section', { 'aria-label': label, 'data-disabled': String(disabled) }, items.map((item) => createElement('div', { key: item.id },
    renderItem(item.id), items.map((_, at) => createElement('button', {
      key: at, type: 'button', 'aria-label': `drop ${item.label} at ${at + 1}`, onClick: () => onMove(item.id, at + 1),
    })))));
}
const slideTitles = () => [...host.querySelectorAll('.jini-office-slide-thumbnail-cover strong')].map((title) => title.textContent);
const current = () => host.querySelector('.jini-office-slide-thumbnail[aria-current] strong')?.textContent;
const drop = (slide: string, position: number) => press(button(`drop ${slide} at ${position}`));

it('moves a slide to a position in one saved step and selects it', async () => {
  const fake = fakeHost();
  const api: { current?: DeckEditorApi } = {};
  await render(editor(fake, createElement(Probe, { into: api })));
  await act(async () => api.current!.moveSlideTo(uuid(100), 3));
  await settle();
  expect(fake.requests).toEqual([{ type: 'move_to', id: uuid(1), revision: 1, slideId: uuid(100), position: 3 }]);
  expect(api.current!.slide.id).toBe(uuid(100));
  expect(api.current!.slideIndex).toBe(2);
  await act(async () => {
    await api.current!.moveSlideTo(uuid(100), 3);
    await api.current!.moveSlideTo(uuid(100), 0);
    await api.current!.moveSlideTo(uuid(100), 4);
    await api.current!.moveSlideTo(uuid(999), 1);
  });
  await act(async () => api.current!.editSlide(blankSlide('bullets', 'Changed')));
  await act(async () => api.current!.moveSlideTo(uuid(100), 1));
  expect(fake.requests).toHaveLength(1);
});

it('keeps the plain slide list without a sorter', async () => {
  await render(editor(fakeHost()));
  expect(host.querySelectorAll('.jini-office-slide-filmstrip ol > li')).toHaveLength(3);
});

it('reorders through the host sorter and saves nothing for a drop in place', async () => {
  const fake = fakeHost({ SlideSorter: FakeSorter });
  await render(editor(fake));
  expect(host.querySelector('.jini-office-slide-filmstrip ol')).toBeNull();
  await drop('Slide 2 · Two', 2);
  expect(fake.requests).toEqual([]);
  await drop('Slide 1 · One', 3);
  expect(fake.requests.map(({ type }) => type)).toEqual(['move_to']);
  expect(slideTitles()).toEqual(['Two', 'Three', 'One']);
  expect(current()).toBe('One');
});

it('restores the order and says why when a move cannot be saved', async () => {
  const fake = fakeHost({ SlideSorter: FakeSorter });
  fake.failing.add('move_to');
  await render(editor(fake));
  await drop('Slide 1 · One', 3);
  expect(fake.requests.map(({ type }) => type)).toEqual(['move_to']);
  expect(slideTitles()).toEqual(['One', 'Two', 'Three']);
  expect(host.textContent).toContain('nope');
});

it('turns the sorter off while there is an unsaved draft', async () => {
  const fake = fakeHost({ SlideSorter: FakeSorter });
  await render(editor(fake));
  await type(titleInput(), 'Unsaved');
  expect(host.querySelector('section[data-disabled]')!.getAttribute('data-disabled')).toBe('true');
  await drop('Slide 1 · One', 3);
  expect(fake.requests).toEqual([]);
});

type PackagedPageOptions = {
  root: HTMLElement; invoke(tool: string, input: object): Promise<unknown>; initialHash: string;
  deleteDeck?: OfficeBridge['deleteDeck']; onRequestDelete?(deck: SlideDeck): Promise<boolean>;
};
// Load the packaged page during collection so its first transform does not consume a test's time limit.
// A variable path keeps the plugin's page source out of this package's type check.
const packagedPageSource = '../../agent-plugins/office/slides/mount.tsx';
const { mountSlides } = await import(/* @vite-ignore */ packagedPageSource) as {
  mountSlides(options: PackagedPageOptions): { destroy(): void };
};

async function openPackagedPage(ports: Pick<PackagedPageOptions, 'deleteDeck' | 'onRequestDelete'> = {}, initialHash = slidesHash(uuid(1))) {
  // jsdom has no CSS.escape, which the sorter uses to find the moved row.
  vi.stubGlobal('CSS', { escape: (value: string) => value });
  const fake = fakeHost();
  const sent: string[] = [];
  const invoke = async (tool: string, input: object) => {
    sent.push(tool);
    if (tool === 'deck.list') return [];
    if (tool === 'deck.open') return fake.decks.get((input as { id: string }).id);
    const { id, ...rest } = input as { id: string };
    return fake.bridge.decks.request({ type: tool.slice('deck.'.length), id, ...rest } as never);
  };
  let page!: ReturnType<typeof mountSlides>;
  await act(async () => { page = mountSlides({ root: host.appendChild(document.createElement('div')), invoke, initialHash, ...ports }); });
  await settle();
  const close = async () => {
    await act(async () => page.destroy());
    vi.unstubAllGlobals();
  };
  return { sent, close };
}

it('keeps the host as the only level-one heading on the deck list', async () => {
  await render(createElement('h1', null, 'Presentations'));
  const { close } = await openPackagedPage({}, slidesHash());
  try {
    expect([...host.querySelectorAll('h1')].map((heading) => heading.textContent)).toEqual(['Presentations']);
    expect(host.querySelector('.jini-office-slide-toolbar.is-title-hidden h2')?.textContent).toBe('Slides');
  } finally {
    await close();
  }
});

it('keeps the host as the only level-one heading when a deck is open', async () => {
  await render(createElement('h1', null, 'Presentations'));
  const { close } = await openPackagedPage();
  try {
    expect([...host.querySelectorAll('h1')].map((heading) => heading.textContent)).toEqual(['Presentations']);
    expect(host.querySelector('h2.jini-office-deck-heading')?.textContent).toBe('Deck 1');
  } finally {
    await close();
  }
});

it('gives the packaged page a sorter without a move menu', async () => {
  const { sent, close } = await openPackagedPage();
  expect(host.querySelectorAll('.jini-sortable-item')).toHaveLength(3);
  expect(host.querySelector('[data-part="menu-button"]')).toBeNull();
  await act(async () => {
    thumbnails()[0]!.focus();
    thumbnails()[0]!.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true }));
  });
  await settle();
  expect(sent.filter((tool) => tool === 'deck.move_to')).toHaveLength(1);
  expect(slideTitles()).toEqual(['Two', 'One', 'Three']);
  await close();
});

it.each([[true, [[{ deckId: uuid(1), expectedRevision: 1 }]]], [false, []]])(
  'asks the packaged page\'s host before deleting a deck (approved: %s)', async (approved, deletions) => {
    const deleteDeck = vi.fn(async () => {});
    const onRequestDelete = vi.fn(async () => approved);
    const { close } = await openPackagedPage({ deleteDeck, onRequestDelete });
    await press(button('More actions'));
    await press(menuItems().find((item) => item.textContent === 'Delete deck')!);
    expect(onRequestDelete).toHaveBeenCalledOnce();
    expect(deleteDeck.mock.calls).toEqual(deletions);
    await close();
  });

it('has no delete button in the packaged page without a host port', async () => {
  const { close } = await openPackagedPage();
  expect(button('Delete deck')).toBeNull();
  await press(button('Export'));
  expect(menuItems().map((item) => item.textContent)).not.toContain('Delete deck');
  await close();
});

it('hands the sorter a drag preview with no controls and no page data', async () => {
  const fake = fakeHost({ SlideSorter: ({ items, renderPreview }: SlideSorterProps) =>
    createElement('output', null, renderPreview?.(items[1]!.id)) });
  await render(editor(fake));
  const preview = host.querySelector('output > .jini-office-slide-thumbnail')!;
  expect(preview.querySelector('.jini-office-slide-thumbnail-cover strong')?.textContent).toBe('Two');
  expect(host.querySelector('output')!.querySelector('button, [data-record-id], [data-record-kind]')).toBeNull();
});

async function toggleFullscreen(request: ((this: Element) => Promise<void>) | undefined) {
  Object.defineProperty(window.HTMLElement.prototype, 'requestFullscreen', { configurable: true, value: request });
  await render(editor(fakeHost()));
  await press(button('Full screen'));
  delete (window.HTMLElement.prototype as { requestFullscreen?: unknown }).requestFullscreen;
  return host.querySelector<HTMLElement>('.jini-office-slides-editor')!;
}

it.each([['the editor', ''], ['the slides root around it', 'jini-office-slides-root']])(
  'asks the browser to make %s full screen', async (_, containerClass) => {
    host.className = containerClass;
    const requested: Element[] = [];
    const section = await toggleFullscreen(async function (this: Element) { requested.push(this); });
    expect(requested).toEqual([containerClass ? host : section]);
    expect(section.getAttribute('data-fullscreen')).toBe('true');
    expect(section.hasAttribute('data-fullscreen-fallback')).toBe(false);
    host.className = '';
  });

it.each([['refuses', () => Promise.reject(new Error('refused'))], ['cannot do it', undefined]])(
  'covers the window when the browser %s, until Escape', async (_, request) => {
    const section = await toggleFullscreen(request);
    expect(section.hasAttribute('data-fullscreen-fallback')).toBe(true);
    await act(async () => { section.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(section.hasAttribute('data-fullscreen')).toBe(false);
    expect(section.hasAttribute('data-fullscreen-fallback')).toBe(false);
  });

it('shows slide HTML indented, and saves only what is typed', async () => {
  const changes: string[] = [];
  const field = (value: string) => createElement(SlideCodeField, { label: 'Slide HTML', value, maxLength: 60, rows: 4, onChange: (html: string) => changes.push(html) });
  const box = () => host.querySelector('textarea')!;
  await render(field('<div><p>One</p><p>Two</p></div>'));
  expect(box().value).toBe('<div>\n  <p>One</p>\n  <p>Two</p>\n</div>');
  expect(changes).toEqual([]);

  const typed = '<div><p>Three</p></div>';
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!.call(box(), typed);
    box().dispatchEvent(new window.Event('input', { bubbles: true }));
  });
  await render(field(typed));
  expect(box().value).toBe(typed);
  await act(async () => { box().focus(); box().blur(); });
  expect(box().value).toBe('<div>\n  <p>Three</p>\n</div>');
  expect(changes).toEqual([typed]);

  await render(field('<p>Another slide</p><p>x</p>'));
  expect(box().value).toBe('<p>Another slide</p>\n<p>x</p>');
  const full = '<div><p>Too long to indent within the limit of it</p></div>';
  await render(field(full));
  expect(box().value).toBe(full);
});

const slidesPage = ({ ui, bridge }: Pick<Host, 'ui' | 'bridge'>, itemId?: string) => createElement(SlidesPage, { ui, bridge, ...(itemId ? { itemId } : {}) });

it('saves an open draft once when the editor closes', async () => {
  const fake = fakeHost();
  const saves: Promise<void>[] = [];
  const files: object[] = [];
  fake.bridge.onLeaveSave = (saving, file) => { saves.push(saving); files.push(file); };
  await render(editor(fake));
  await type(titleInput(), 'Kept');
  await render(null);
  await Promise.all(saves);
  expect(files).toEqual([{ id: uuid(1), title: 'Deck 1' }]);
  expect(fake.requests).toMatchObject([{ type: 'update_slide', id: uuid(1), revision: 1, patch: { title: 'Kept' } }]);
});

it('sends nothing on closing when there is no draft or it was already saved', async () => {
  const fake = fakeHost();
  const onLeaveSave = vi.fn();
  fake.bridge.onLeaveSave = onLeaveSave;
  const into: { current?: DeckEditorApi } = {};
  await render(editor(fake));
  await render(null);
  expect(fake.requests).toEqual([]);
  await render(editor(fake, createElement(Probe, { into })));
  await act(async () => into.current!.editSlide({ ...into.current!.content, title: 'Saved' }));
  await act(async () => into.current!.saveSlide());
  await render(null);
  expect(fake.requests.map(({ type: kind }) => kind)).toEqual(['update_slide']);
  expect(onLeaveSave).not.toHaveBeenCalled();
});

it('lets the host save an open draft for a closing window', async () => {
  const fake = fakeHost();
  let guard!: Parameters<NonNullable<OfficeBridge['guardClose']>>[0];
  const unguard = vi.fn();
  fake.bridge.guardClose = (next) => { guard = next; return unguard; };
  await render(editor(fake));
  expect(guard.unsaved()).toBe(false);
  await type(titleInput(), 'Kept');
  expect(guard.unsaved()).toBe(true);
  await act(async () => { await guard.save(); });
  await settle();
  expect(guard.unsaved()).toBe(false);
  expect(fake.requests).toMatchObject([{ type: 'update_slide', patch: { title: 'Kept' } }]);

  fake.failing.add('update_slide');
  await type(titleInput(), 'Lost');
  const version = guard.version();
  await act(async () => { await guard.save(); });
  expect(guard.unsaved()).toBe(true);
  expect(guard.version()).toBe(version);
  await render(null);
  expect(unguard).toHaveBeenCalled();
});

it('hands over a save already running and opens the deck again after it', async () => {
  const fake = fakeHost();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const { editDeck, invoke } = fake.ui;
  const events: string[] = [];
  fake.ui.editDeck = async (request) => { await gate; events.push('saved'); return editDeck(request); };
  fake.ui.invoke = (tool, input) => { events.push('opened'); return invoke(tool, input); };
  const into: { current?: DeckEditorApi } = {};
  await render(editor(fake, createElement(Probe, { into })));
  await act(async () => into.current!.editSlide({ ...into.current!.content, title: 'Running' }));
  await act(async () => { void into.current!.saveSlide(); });
  await render(null);
  await render(editor(fake));
  expect(events).toEqual(['opened']);
  release();
  await settle();
  expect(events).toEqual(['opened', 'saved', 'opened']);
  expect(fake.requests).toHaveLength(1);
});

it('says on the Slides page why the last save failed', async () => {
  const fake = fakeHost();
  fake.failing.add('update_slide');
  await render(slidesPage(fake, uuid(1)));
  await type(titleInput(), 'Lost');
  await render(slidesPage(fake));
  await settle();
  expect(host.querySelector('[role="alert"]')!.textContent).toBe('Deck 1: Your last slide changes were not saved. nope');
});

it('opens the deck again when its last save hangs', async () => {
  const fake = fakeHost();
  fake.ui.editDeck = () => new Promise<never>(() => {});
  await render(slidesPage(fake, uuid(1)));
  await type(titleInput(), 'Hanging');
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    await act(async () => root.render(slidesPage(fake)));
    await act(async () => root.render(slidesPage(fake, uuid(1))));
    expect(titleInput()).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  } finally { vi.useRealTimers(); }
  await settle();
  expect(titleInput().value).toBe('One');
  expect(host.querySelector('[role="alert"]')!.textContent).toBe('Deck 1: Saving took too long, so your last changes may be missing.');
});

// The file list links to a deck by its slug, and renaming the deck changes that slug.
it('follows edits and a rename in a deck opened by its slug', async () => {
  const fake = fakeHost();
  const listeners = new Set<() => void>();
  fake.bridge.decks.onChanged = ({ listener }) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
  const address = { slug: 'deck-1' };
  const sluggedDeck = () => ({ ...fake.decks.get(uuid(1))!, ...address });
  let release = () => {};
  let reading: Promise<void> | undefined;
  fake.ui.invoke = (async () => { await reading; return sluggedDeck(); }) as DocumentsUi['invoke'];
  const { editDeck } = fake.ui;
  fake.ui.editDeck = async (request) => {
    await editDeck(request);
    if (request.type === 'rename') {
      Object.assign(fake.decks.get(uuid(1))!, { title: request.title });
      address.slug = 'plan';
    }
    return sluggedDeck();
  };
  const into: { current?: DeckEditorApi } = {};
  await render(createElement(DeckEditor, { ui: fake.ui, bridge: fake.bridge, id: 'deck-1' }, createElement(Probe, { into })));
  await act(async () => into.current!.selectSlide(uuid(101)));

  // The deck is read again after every edit; until that read ends the edit's own reply must show.
  reading = new Promise((resolve) => { release = resolve; });
  await act(async () => into.current!.actions.addSlide());
  expect(into.current!.deck.slides).toHaveLength(4);
  expect(into.current!.slideIndex).toBe(2);
  release();

  await act(async () => { await fake.ui.editDeck({ type: 'rename', id: uuid(1), revision: 2, title: 'Plan' }); });
  await act(async () => { for (const changed of listeners) changed(); });
  await settle();
  expect(host.textContent).not.toContain('Opening deck');
  expect(into.current!.deck).toMatchObject({ title: 'Plan', slug: 'plan' });
});

it('opens the export menu towards the side that has room', async () => {
  const measure = vi.spyOn(window.Element.prototype, 'getBoundingClientRect');
  let left = 0;
  measure.mockImplementation(function rect(this: Element) {
    const box = this.getAttribute('role') === 'menu' ? { left, right: left + 160 } : { left: 12, right: 368 };
    return box as DOMRect;
  });
  try {
    await render(editor(fakeHost()));
    const alignedToStart = async (at: number) => {
      left = at;
      await press(button('Export'));
      const aligned = host.querySelector('[role="menu"]')!.hasAttribute('data-align-start');
      await press(button('Export'));
      return aligned;
    };
    expect(await alignedToStart(-100)).toBe(true);
    expect(await alignedToStart(180)).toBe(false);
  } finally { measure.mockRestore(); }
});

it('keeps the export menu inside a box that cuts off the editor', async () => {
  const measure = vi.spyOn(window.Element.prototype, 'getBoundingClientRect');
  measure.mockImplementation(function rect(this: Element) {
    return (this.getAttribute('role') === 'menu' ? { left: 180, right: 340 } : { left: 12, right: 368 }) as DOMRect;
  });
  host.style.overflowX = 'hidden';
  Object.defineProperty(host, 'clientWidth', { value: 300, configurable: true });
  try {
    await render(editor(fakeHost()));
    await press(button('Export'));
    const list = host.querySelector<HTMLElement>('[role="menu"]')!;
    expect(list.hasAttribute('data-align-start')).toBe(true);
    // The box ends at 312 and the stubbed list at 340.
    expect(list.style.translate).toBe('-28px');
  } finally {
    measure.mockRestore();
    host.style.overflowX = '';
    delete (host as { clientWidth?: number }).clientWidth;
  }
});

it('opens a deck from the list when the address already names it', async () => {
  const fake = fakeHost();
  const { decks } = fake.bridge;
  const summary = { id: uuid(1), revision: 1, title: 'Deck 1', theme: 'paper', slideCount: 3 };
  const { request } = decks;
  decks.request = (async (input: DeckRequest) => input.type === 'list' ? [summary] : request(input)) as DecksBridge['request'];
  window.location.hash = slidesHash(uuid(1));
  await settle();
  const ui = createDocumentsUi({ decks, invoke: fake.ui.invoke as never }, { initialHash: slidesHash() });
  await render(createElement(SlidesPage, { ui, bridge: fake.bridge }));
  await press(host.querySelector<HTMLElement>('.jini-office-slide-tile')!);
  expect(titleInput().value).toBe('One');
  window.location.hash = '';
});

it('counts dialog padding in its width, so the full-window presenter fits', async () => {
  const style = document.head.appendChild(document.createElement('style'));
  style.textContent = await readFile(new URL('../src/slides/styles.css', import.meta.url), 'utf8');
  try {
    const fake = fakeHost();
    await render(createElement(DeckEditor, { ...fake, id: uuid(1), presentation: { mode: 'presenter', slideId: uuid(100) } }));
    expect(window.getComputedStyle(host.querySelector('dialog')!).boxSizing).toBe('border-box');
  } finally { style.remove(); }
});

it('says so when a host connects no assistant, instead of dropping the request', () => {
  const fake = fakeHost();
  const ui = createDocumentsUi({ decks: fake.bridge.decks, invoke: fake.ui.invoke as never });
  expect(() => ui.composeForAssistant('Revise slide 1')).toThrow('no assistant is connected');
});

it('runs a chosen file import with the controls a host gets by default, and reports the result', async () => {
  const { ui, bridge } = fakeHost();
  const importPresentation = vi.fn(async (_file: File): Promise<never> => {
    throw Object.assign(new Error('The file is damaged.'), { code: 'bad-format' });
  });
  await render(createElement(SlidesPage, { ui, bridge: { ...bridge, importPresentation } }));
  const list = host.querySelector('.jini-office-deck-list')!;
  expect(list.querySelector('.jini-office-deck-drop')).toBeNull();
  const drag = new window.Event('dragover', { bubbles: true, cancelable: true });
  Object.defineProperty(drag, 'dataTransfer', { value: { types: ['Files'] } });
  await act(async () => { list.dispatchEvent(drag); });
  expect(drag.defaultPrevented).toBe(true);
  expect(host.querySelector('.jini-office-deck-drop')?.textContent).toContain('.potx');
  expect(host.querySelector('.jini-office-deck-drop')?.textContent).toContain('.pptx');
  await act(async () => { list.dispatchEvent(new window.MouseEvent('dragleave', { bubbles: true })); });
  expect(list.querySelector('.jini-office-deck-drop')).toBeNull();
  const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, 'files', { value: [new window.File(['x'], 'bad.pptx')], configurable: true });
  await act(async () => { input.dispatchEvent(new window.Event('change', { bubbles: true })); });
  await settle();
  expect(importPresentation).toHaveBeenCalledTimes(1);
  expect(host.querySelector('[role="status"]')?.textContent).toContain('bad.pptx: The file is damaged. [bad-format]');
});

const menuTrigger = (name: string) => [...host.querySelectorAll<HTMLButtonElement>('.jini-office-chrome-text')].find((item) => item.textContent === name)!;
const chromeItems = () => [...host.querySelectorAll<HTMLButtonElement>('.jini-office-chrome-panel [role^="menuitem"]')];
const chromeItem = (name: string) => chromeItems().find((item) => item.querySelector('.jini-office-chrome-item-label')!.textContent === name)!;
const chromeNames = () => chromeItems().map((item) => item.querySelector('.jini-office-chrome-item-label')!.textContent);
const status = () => host.querySelector('.jini-office-chrome-status')!.textContent;

it('offers only the editor’s own actions in File, Edit, Insert and Slide, and delete only with a host port', async () => {
  const fake = fakeHost();
  await render(editor(fake));
  await press(menuTrigger('File'));
  expect(chromeNames()).toEqual(['Present', 'Rename', 'Make a copy', 'Version history', 'Print', 'Export PPTX', 'Export PDF', 'Export slide PNG']);
  await press(menuTrigger('File'));
  await press(menuTrigger('Edit'));
  expect(chromeNames()).toEqual(['Undo', 'Find and replace']);
  await press(menuTrigger('Edit'));
  await press(menuTrigger('Insert'));
  expect(chromeNames()).toEqual(['Add slide', 'Duplicate slide', 'Emoji', 'Special characters']);
  await press(chromeItem('Add slide'));
  expect(fake.requests).toMatchObject([{ type: 'add_slide', id: uuid(1), afterSlideId: uuid(100) }]);
  expect(chromeItems()).toEqual([]);
});

it('deletes from the File menu only after the host approves', async () => {
  const fake = fakeHost();
  const deleteDeck = vi.fn(async () => {});
  const onRequestDelete = vi.fn(async () => false);
  await render(createElement(DeckEditor, { ui: fake.ui, bridge: { ...fake.bridge, deleteDeck }, onRequestDelete, id: uuid(1) }));
  await press(menuTrigger('File'));
  await press(chromeItem('Delete deck'));
  expect(onRequestDelete).toHaveBeenCalledOnce();
  expect(deleteDeck).not.toHaveBeenCalled();
});

it('leaves out of File what the host’s toolbar arrangement leaves out', async () => {
  const fake = fakeHost();
  await render(editor({ ...fake, bridge: { ...fake.bridge, deleteDeck: async () => {} } },
    createElement(DeckToolbar, { buttons: ['undo'], menu: ['exportPdf'] })));
  await press(menuTrigger('File'));
  expect(chromeNames()).toEqual(['Present', 'Rename', 'Make a copy', 'Version history', 'Print', 'Export PDF']);
});

it('returns focus to the menu button when a focused entry is run', async () => {
  await render(editor(fakeHost()));
  await press(menuTrigger('Insert'));
  await press(chromeItem('Add slide'));
  expect(document.activeElement).toBe(menuTrigger('Insert'));
});

it('puts keyboard focus on the first entry that can be used', async () => {
  // Undo leads Edit; with nothing to undo it is disabled and focus must skip it.
  const fake = fakeHost();
  fake.decks.set(uuid(1), { ...fake.decks.get(uuid(1))!, canUndo: false });
  await render(editor(fake));
  menuTrigger('Edit').focus();
  await key('ArrowDown');
  await act(async () => { await new Promise((resolve) => window.requestAnimationFrame(resolve)); });
  expect(document.activeElement).toBe(chromeItem('Find and replace'));
});

it('says in the menu row whether the slide is saved', async () => {
  await render(editor(fakeHost()));
  expect(status()).toBe('Saved');
  await type(titleInput(), 'Changed');
  expect(status()).toBe('Unsaved changes');
});

it('hides and shows the slide details, and keeps them while a draft is open', async () => {
  await render(editor(fakeHost()));
  const section = host.querySelector<HTMLElement>('.jini-office-slides-editor')!;
  expect(button('Slide details').getAttribute('aria-pressed')).toBe('true');
  await press(button('Slide details'));
  expect(section.getAttribute('data-details')).toBe('closed');
  await press(button('Slide details'));
  await type(titleInput(), 'Changed');
  expect(section.getAttribute('data-details')).toBe('open');
  expect(button('Slide details').disabled).toBe(true);
});

it('closes the details over a narrow slide until asked, and Escape closes them again', async () => {
  const widths: Array<(width: number) => void> = [];
  Object.defineProperty(window, 'ResizeObserver', { configurable: true, value: class {
    constructor(private callback: (entries: Array<{ contentRect: { width: number } }>) => void) {}
    observe(element: Element) {
      if (element.classList.contains('jini-office-slides-editor')) widths.push((width) => this.callback([{ contentRect: { width } }]));
    }
    disconnect() {}
  } });
  try {
    await render(editor(fakeHost()));
    const resized = (width: number) => { for (const report of widths) report(width); };
    const section = host.querySelector<HTMLElement>('.jini-office-slides-editor')!;
    await act(async () => resized(600));
    expect(section.getAttribute('data-details')).toBe('closed');
    expect(section.hasAttribute('data-narrow')).toBe(true);
    await press(button('Slide details'));
    expect(section.getAttribute('data-details')).toBe('open');
    titleInput().focus();
    await key('Escape');
    expect(section.getAttribute('data-details')).toBe('closed');
    expect(document.activeElement).toBe(button('Slide details'));
    await act(async () => resized(900));
    expect(section.getAttribute('data-details')).toBe('open');
  } finally { delete (window as { ResizeObserver?: unknown }).ResizeObserver; }
});

it('keeps the details of an arrangement without the button', async () => {
  await render(editor(fakeHost(), createElement(DeckInspector)));
  expect(host.querySelector('.jini-office-slides-editor')!.hasAttribute('data-details')).toBe(false);
});

it('places a host’s own icon button in the menu row', async () => {
  await render(editor(fakeHost(), createElement(DeckToolbar, { menuRowButtons: createElement('button', { type: 'button' }, 'Share') })));
  expect(host.querySelector('.jini-office-chrome-menu-row')!.textContent).toContain('Share');
});


it('moves the same slide to either end through the Slide menu and disables unavailable moves', async () => {
  const fake = fakeHost();
  await render(editor(fake));
  await press(menuTrigger('Slide'));
  expect(chromeNames()).toEqual(['Move up', 'Move down', 'Move to start', 'Move to end', 'Remove slide']);
  expect(chromeItem('Move up').disabled).toBe(true);
  expect(chromeItem('Move to start').disabled).toBe(true);
  await press(chromeItem('Move to end'));
  expect(thumbnails().map((item) => item.getAttribute('aria-label'))).toEqual(['Slide 1 · Two', 'Slide 2 · Three', 'Slide 3 · One']);
  expect(thumbnails()[2]?.getAttribute('aria-current')).toBe('step');
  await press(menuTrigger('Slide'));
  expect(chromeItem('Move to end').disabled).toBe(true);
  await press(chromeItem('Move to start'));
  expect(thumbnails()[0]?.getAttribute('aria-label')).toBe('Slide 1 · One');
  expect(thumbnails()[0]?.getAttribute('aria-current')).toBe('step');
  expect(fake.requests.filter(({ type }) => type === 'move_to')).toEqual([
    { type: 'move_to', id: uuid(1), slideId: uuid(100), position: 3, revision: 1 },
    { type: 'move_to', id: uuid(1), slideId: uuid(100), position: 1, revision: 2 },
  ]);
});

async function chooseMenu(menu: string, item: string) {
  await press(menuTrigger(menu));
  await press(chromeItem(item));
}

const dialog = () => host.querySelector<HTMLDialogElement>('dialog[open]')!;
const dialogButton = (name: string) => [...dialog().querySelectorAll('button')]
  .find((item) => (item.getAttribute('aria-label') ?? item.textContent?.trim()) === name)!;

it('hides and shows the filmstrip and reflects its visibility in View', async () => {
  await render(editor(fakeHost()));
  await press(menuTrigger('View'));
  expect(chromeItem('Show filmstrip').getAttribute('aria-checked')).toBe('true');
  await press(chromeItem('Show filmstrip'));
  expect(host.querySelector('.jini-office-slide-filmstrip')).toBeNull();
  await press(menuTrigger('View'));
  expect(chromeItem('Show filmstrip').getAttribute('aria-checked')).toBe('false');
  await press(chromeItem('Show filmstrip'));
  expect(thumbnails()).toHaveLength(3);
});

it('zooms the stage and lets the user return to Fit', async () => {
  await render(editor(fakeHost()));
  const stage = host.querySelector<HTMLElement>('.jini-office-slide-stage')!;
  await chooseMenu('View', 'Zoom');
  expect(dialogButton('Fit').getAttribute('aria-pressed')).toBe('true');
  await press(dialogButton('125%'));
  expect(stage.style.getPropertyValue('--jini-office-slide-zoom-width')).toBe('1200px');
  await chooseMenu('View', 'Zoom');
  expect(dialogButton('125%').getAttribute('aria-pressed')).toBe('true');
  await press(dialogButton('Fit'));
  expect(stage.style.getPropertyValue('--jini-office-slide-zoom-width')).toBe('');
});

it('shows all slides in a grid and selects the chosen slide', async () => {
  await render(editor(fakeHost()));
  await chooseMenu('View', 'Grid view');
  expect([...dialog().querySelectorAll('ol button')].map((item) => item.getAttribute('aria-label')))
    .toEqual(['Slide 1 · One', 'Slide 2 · Two', 'Slide 3 · Three']);
  expect(dialogButton('Slide 1 · One').getAttribute('aria-current')).toBe('step');
  await press(dialogButton('Slide 3 · Three'));
  expect(dialog()).toBeNull();
  expect(thumbnails()[2]?.getAttribute('aria-current')).toBe('step');
  expect(document.activeElement).toBe(menuTrigger('View'));
});

it('finds passages across slides and replaces them in one undoable edit', async () => {
  const fake = fakeHost();
  fake.decks.set(uuid(1), makeDeck(1, ['Plan next', 'plan later', 'Other']));
  await render(editor(fake));
  await chooseMenu('Edit', 'Find and replace');
  const inputs = dialog().querySelectorAll('input');
  await type(inputs[0]!, 'Plan');
  expect(dialog().querySelector('[role="status"]')?.textContent).toBe('Matching text passages: 2');
  await act(async () => { dialog().querySelector('form')!.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); });
  expect(fake.requests).toEqual([]);
  await press(inputs[2]!);
  expect(dialog().querySelector('[role="status"]')?.textContent).toBe('Matching text passages: 1');
  await type(inputs[1]!, 'Schedule');
  await press(dialogButton('Replace all'));
  expect(thumbnails().map((item) => item.getAttribute('aria-label'))).toEqual([
    'Slide 1 · Schedule next', 'Slide 2 · plan later', 'Slide 3 · Other',
  ]);
  expect(fake.requests.filter(({ type }) => type === 'replace_text')).toEqual([
    { type: 'replace_text', id: uuid(1), revision: 1, find: 'Plan', replace: 'Schedule', matchCase: true },
  ]);
  await chooseMenu('Edit', 'Undo');
  expect(thumbnails()[0]?.getAttribute('aria-label')).toBe('Slide 1 · Plan next');
});

it('opens a match on another slide without changing the deck', async () => {
  const fake = fakeHost();
  await render(editor(fake));
  await chooseMenu('Edit', 'Find and replace');
  await type(dialog().querySelector('input')!, 'Three');
  await press(dialogButton('Slide 3 · Three'));
  expect(thumbnails()[2]?.getAttribute('aria-current')).toBe('step');
  expect(fake.requests).toEqual([]);
});

it('inserts an emoji and special character into the slide draft through the picker', async () => {
  const fake = fakeHost();
  await render(editor(fake));
  await chooseMenu('Insert', 'Emoji');
  await press(dialogButton('🎉'));
  expect(titleInput().value).toBe('One🎉');
  await chooseMenu('Insert', 'Special characters');
  await press(dialogButton('©'));
  expect(titleInput().value).toBe('One🎉©');
  expect(status()).toBe('Unsaved changes');
  await press([...host.querySelectorAll('button')].find((item) => item.textContent === 'Save slide')!);
  expect(fake.requests).toMatchObject([{ type: 'update_slide', patch: { title: 'One🎉©' } }]);
});

it('counts only speaker notes, including unsaved notes on the current slide', async () => {
  const fake = fakeHost();
  const deck = fake.decks.get(uuid(1))!;
  deck.slides[0]!.content.notes = 'One word';
  deck.slides[1]!.content.notes = 'Three more words';
  await render(editor(fake));
  const notes = [...host.querySelectorAll('textarea')].find((item) => item.closest('label')?.textContent?.startsWith('Speaker notes'))!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!.call(notes, 'One more word! 🎉');
    notes.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
  await chooseMenu('Tools', 'Word count');
  expect([...dialog().querySelectorAll('dd')].map((item) => item.textContent)).toEqual(['3', '6']);
  expect(fake.requests).toEqual([]);
});

it('lists menu and presentation keyboard shortcuts and restores focus on close', async () => {
  await render(editor(fakeHost()));
  await chooseMenu('Help', 'Keyboard shortcuts');
  expect(dialog().querySelector('dl')?.textContent).toContain('Open a focused menuDown Arrow');
  expect(dialog().querySelector('dl')?.textContent).toContain('Next slide in presentationRight Arrow / Page Down');
  await press(dialogButton('Close'));
  expect(document.activeElement).toBe(menuTrigger('Help'));
});

it('copies the deck contents and style into a new deck and opens it', async () => {
  // Designed deck previews use observers that jsdom does not supply.
  const observer = class { observe() {} disconnect() {} };
  vi.stubGlobal('ResizeObserver', observer);
  vi.stubGlobal('IntersectionObserver', observer);
  const openDeck = vi.fn();
  const fake = fakeHost({ openDeck });
  const deck = fake.decks.get(uuid(1))!;
  deck.style = defaultDeckStyle;
  deck.theme = 'fern';
  deck.slides[0]!.content.notes = 'Remember this';
  await render(editor(fake));
  await chooseMenu('File', 'Make a copy');
  const copy = fake.decks.get(uuid(3))!;
  expect(copy.slides.map(({ content }) => content)).toEqual(deck.slides.map(({ content }) => content));
  expect(copy.slides[0]?.id).not.toBe(deck.slides[0]?.id);
  expect(copy).toMatchObject({ title: 'Copy of Deck 1', theme: 'fern', style: defaultDeckStyle, revision: 1 });
  expect(openDeck).toHaveBeenCalledWith(uuid(3), 'Copy of Deck 1');
  expect(fake.decks.get(uuid(1))?.revision).toBe(1);
});

it('browses earlier versions and restores the chosen snapshot through the editor', async () => {
  const fake = fakeHost();
  const current = fake.decks.get(uuid(1))!;
  const earlier = { ...makeDeck(1, ['Earlier opening']), title: 'Earlier deck' };
  fake.decks.set(current.id, { ...current, revision: 3 });
  fake.history.set(current.id, [{ ...current, title: 'Recent deck' }, earlier]);
  await render(editor(fake));
  await chooseMenu('File', 'Version history');
  const select = dialog().querySelector('select')!;
  expect([...select.options].map((option) => option.textContent)).toEqual([
    'Earlier version 1 · Recent deck', 'Earlier version 2 · Earlier deck',
  ]);
  await act(async () => {
    select.value = '1';
    select.dispatchEvent(new window.Event('change', { bubbles: true }));
  });
  expect(dialog().querySelector('[aria-label="Version outline"]')?.textContent).toContain('Earlier opening');
  await press(dialogButton('Restore this version'));
  expect(thumbnails().map((item) => item.getAttribute('aria-label'))).toEqual(['Slide 1 · Earlier opening']);
  expect(fake.requests).toEqual([
    { type: 'history', id: uuid(1), revision: 3 },
    { type: 'restore', id: uuid(1), revision: 3, version: 1 },
  ]);
});

it('prepares a printable PDF of the entire saved deck and releases it when closed', async () => {
  const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:printable');
  const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  try {
    const fake = fakeHost();
    await render(editor(fake));
    await chooseMenu('File', 'Print');
    await act(async () => { await vi.waitFor(() => expect(createObjectURL).toHaveBeenCalledOnce()); });
    expect(dialog().querySelector('iframe')?.getAttribute('src')).toBe('blob:printable');
    expect(dialog().querySelector('a')?.textContent).toBe('Open printable PDF');
    expect(createObjectURL.mock.calls[0]?.[0]).toMatchObject({ type: 'application/pdf' });
    expect(fake.requests).toMatchObject([{ type: 'export', id: uuid(1), revision: 1, format: 'pdf', slideId: undefined }]);
    await press(dialogButton('Close'));
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:printable');
  } finally {
    createObjectURL.mockRestore();
    revokeObjectURL.mockRestore();
  }
});

it('keeps what each layout held, and undoes unsaved changes one place at a time', async () => {
  const fake = fakeHost();
  await render(editor(fake));
  const inspector = () => host.querySelector('.jini-office-slide-inspector')!;
  const layout = () => inspector().querySelector('select')!;
  const bullets = () => inspector().querySelector('textarea')!;
  const set = (element: HTMLElement, value: string, event = 'input') => act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value')!.set!.call(element, value);
    element.dispatchEvent(new window.Event(event, { bubbles: true }));
  });
  const choose = (value: string) => set(layout(), value, 'change');

  await set(bullets(), 'One');
  await set(bullets(), 'One\nTwo');
  await choose('title');
  await type(titleInput(), 'Renamed');
  await choose('bullets');
  // Switching back brings the layout's words, with the title as it is now.
  expect([bullets().value, titleInput().value]).toEqual(['One\nTwo', 'Renamed']);

  expect(button('Undo').disabled).toBe(false);
  await press(button('Undo'));
  expect([layout().value, titleInput().value]).toEqual(['title', 'Renamed']);
  await press(button('Undo'));
  expect([layout().value, titleInput().value]).toEqual(['title', 'One']);
  await press(button('Undo'));
  expect([layout().value, bullets().value]).toEqual(['bullets', 'One\nTwo']);
  // The two edits of the same field were one step.
  await press(button('Undo'));
  expect([bullets().value, status()]).toEqual(['', 'Saved']);
  expect(fake.requests).toEqual([]);
});

it('keeps one Undo step when a keystroke in the middle of it changes nothing', async () => {
  const api: { current?: DeckEditorApi } = {};
  await render(editor(fakeHost(), createElement(Probe, { into: api })));
  const title = (value: string) => act(async () => { api.current!.editSlide({ ...api.current!.content, title: value }); });
  await title('cd');
  await title('cd');
  await title('cd e');
  await act(async () => { await api.current!.actions.undo(); });
  expect(api.current!.draft).toBeUndefined();
});

