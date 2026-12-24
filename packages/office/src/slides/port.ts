import type { z } from 'zod';
import type { OfficeFile } from '../export.js';
import { OfficeError } from '../core/errors.js';
import type { OfficeRef } from '../storage.js';
import {
  deckCreate, deckExportMime, deckExportName, deckMarkupSave, slideSize, type DeckEditRequest, type DeckExportFormat,
  type DeckSummary, type SlideContent, type SlideDeck, type SlideScreenshot,
} from './schema.js';
import type { SlideMarkups } from './slide-markups.js';
import type { SlideDocuments, SlideRenderer } from './slide-ports.js';
import { withinExportLimit } from './export-limit.js';
import type { DeckStore } from './store.js';

export type DeckRef = OfficeRef<'slides'>;
export type DeckSnapshot = SlideDeck & { readonly ref: DeckRef };
export type DeckSelector = { ref: DeckRef; expectedRevision?: number };
export type DeckSlideSelector = DeckSelector & { slideId: string };
type DeckChange<T = DeckEditRequest> = T extends DeckEditRequest
  ? Omit<T, 'id' | 'revision'> & { ref: DeckRef; expectedRevision: number } : never;
export type DeckPresentation = { ref: DeckRef; slideId: string; mode: 'presenter' | 'audience' };

/** Presenters select a slide locally without writing a deck revision. */
export interface DeckPresenterState {
  present(input: DeckPresentation): void;
}

export interface DeckPort {
  list(query?: { query?: string; offset?: number; limit?: number }): Promise<{ items: DeckSummary[]; nextOffset: number | null }>;
  get(target: DeckSelector): Promise<DeckSnapshot>;
  create(input: z.input<typeof deckCreate>): Promise<DeckSnapshot>;
  edit(input: Exclude<DeckChange, { type: 'undo' }>): Promise<DeckSnapshot>;
  undo(target: { ref: DeckRef; expectedRevision: number }): Promise<DeckSnapshot>;
  preview(input: DeckSlideSelector & { draft?: SlideContent }): Promise<string>;
  capture(input: DeckSlideSelector & { signal?: AbortSignal }): Promise<SlideScreenshot>;
  saveMarkup(input: DeckSlideSelector & { dataUrl: string; note: string }): Promise<{ saved: true }>;
  export(input: DeckSelector & { slideId?: string; format: DeckExportFormat; signal?: AbortSignal }): Promise<OfficeFile>;
}

function asSnapshot(deck: SlideDeck): DeckSnapshot {
  return { ...deck, ref: deck.id as DeckRef };
}

function matchingSlide(deck: SlideDeck, slideId: string | undefined) {
  const index = slideId === undefined ? 0 : deck.slides.findIndex(({ id }) => id === slideId);
  if (!deck.slides[index]) throw new OfficeError('not-found', 'This slide is unavailable.');
  return index;
}

/** Bind the portable API to the saved deck store and the host's optional render and markup adapters. */
export function createDeckPort({ store, documents, renderer, markups, maxExportBytes }: {
  store: DeckStore;
  documents?: SlideDocuments;
  renderer?: SlideRenderer;
  markups?: SlideMarkups;
  maxExportBytes?: number;
}): DeckPort {
  function get({ ref, expectedRevision }: DeckSelector) {
    const deck = store.get({ id: ref });
    // A caller can opt into a saved revision when it is about to publish or edit a slide.
    if (expectedRevision !== undefined && expectedRevision !== deck.revision) {
      throw new OfficeError('stale-revision', 'The deck changed. Use its latest saved revision and retry.');
    }
    return asSnapshot(deck);
  }
  function rendering() {
    if (!documents || !renderer) throw new OfficeError('missing-capability', 'The host has not provided slide rendering.');
    return { documents, renderer };
  }
  return {
    list: async ({ query = '', offset = 0, limit } = {}) => {
      const text = query.trim().toLowerCase();
      const matches = store.list().filter(({ title, slug }) => title.toLowerCase().includes(text) || slug?.toLowerCase().includes(text));
      const items = matches.slice(offset, limit === undefined ? undefined : offset + limit);
      const end = offset + items.length;
      return { items, nextOffset: end < matches.length ? end : null };
    },
    get: async (target) => get(target),
    create: async (input) => {
      const parsed = deckCreate.safeParse(input);
      if (!parsed.success) throw new OfficeError('invalid-data', parsed.error.issues.map(({ message }) => message).join('. '));
      return asSnapshot(store.create(parsed.data));
    },
    edit: async ({ ref, expectedRevision, ...input }) => asSnapshot(store.edit({ ...input, id: ref, revision: expectedRevision })),
    undo: async ({ ref, expectedRevision }) => asSnapshot(store.edit({ id: ref, revision: expectedRevision, type: 'undo' })),
    preview: async (input) => {
      if (!documents) throw new OfficeError('missing-capability', 'The host has not provided slide previews.');
      const deck = get(input);
      return documents(deck, matchingSlide(deck, input.slideId), input.draft);
    },
    capture: async (input) => {
      const capture = rendering();
      const deck = get(input);
      const html = await capture.documents(deck, matchingSlide(deck, input.slideId));
      return { ...slideSize, dataUrl: `data:image/png;base64,${await capture.renderer.capture(html, input.signal)}` };
    },
    saveMarkup: async (input) => {
      if (!markups) throw new OfficeError('missing-capability', 'The host has not provided slide markup storage.');
      const deck = get(input);
      matchingSlide(deck, input.slideId);
      const parsed = deckMarkupSave.safeParse({
        id: deck.id, revision: deck.revision, slideId: input.slideId, dataUrl: input.dataUrl, note: input.note,
      });
      if (!parsed.success) throw new OfficeError('bad-format', 'Save a PNG or JPEG markup with a valid review note.');
      markups.save(parsed.data);
      return { saved: true };
    },
    export: async (input) => {
      const capture = rendering();
      const deck = get(input);
      // The selection applies to single-image exports. PDF and PPTX contain the whole deck.
      if (input.slideId && input.format !== 'png') throw new OfficeError('invalid-range', 'Use a slide ID only when exporting a PNG.');
      const index = matchingSlide(deck, input.slideId);
      const bytes = await capture.renderer.render(deck, capture.documents, input.format, index, input.signal);
      return { name: deckExportName(deck.title, input.format, index + 1), mimeType: deckExportMime[input.format], bytes: withinExportLimit(bytes, input.format, maxExportBytes) };
    },
  };
}
