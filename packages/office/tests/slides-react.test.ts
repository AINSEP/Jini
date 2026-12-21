import { parseHTML } from 'linkedom';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { slidesHash, type SlideDeck } from '../src/slides.js';
import { DeckDeleteControl } from '../src/slides/react/DeckDeleteControl.js';
import type { DocumentsUi } from '../src/slides/react/ports.js';

const deck: SlideDeck = { id: 'deck', revision: 3, title: 'Deck', theme: 'paper', slides: [], canUndo: false };
const ui: Pick<DocumentsUi, 'useT' | 'IconButton'> = {
  useT: () => (text) => text,
  IconButton: ({ label, onClick }) => createElement('button', { onClick }, label),
};

afterEach(() => vi.unstubAllGlobals());

it.each([false, true, undefined])('deletes from the toolbar with host approval %s', async (decision) => {
  const { window, document } = parseHTML('<html><body><main></main></body></html>');
  const location = { hash: slidesHash(deck.id) };
  vi.stubGlobal('window', window);
  vi.stubGlobal('document', document);
  vi.stubGlobal('location', location);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.querySelector('main')!;
  const root = createRoot(host);
  const deleteDeck = vi.fn(async () => {});
  const approve = vi.fn(async () => decision === true);
  try {
    await act(async () => root.render(createElement(DeckDeleteControl, {
      ui, deck, disabled: false, run: async (work) => work(), deleteDeck,
      onRequestDelete: decision === undefined ? undefined : approve,
    })));
    const button = host.querySelector('button')!;
    expect(button.textContent).toBe('Delete deck');
    await act(async () => button.click());
    expect(approve.mock.calls).toEqual(decision === undefined ? [] : [[deck]]);
    expect(deleteDeck.mock.calls).toEqual(decision === false ? [] : [[{ deckId: deck.id, expectedRevision: deck.revision }]]);
    expect(location.hash).toBe(decision === false ? slidesHash(deck.id) : slidesHash());
    if (decision === true) expect(approve.mock.invocationCallOrder[0]).toBeLessThan(deleteDeck.mock.invocationCallOrder[0]!);
  } finally {
    await act(async () => root.unmount());
  }
});
