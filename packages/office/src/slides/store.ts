import { OfficeError } from '../core/errors.js';
import type { z } from 'zod';
import {
  blankSlide, defaultDeckStyle, deckStyle, slideContent, type deckCreate, type DeckDraft, type DeckEditRequest, type DeckSlide,
  type DeckStyle, type DeckSummary, type DeckVersion, type DeckTarget, type SlideDeck, type SlidePatch, type deckStylePatch,
} from './schema.js';
import { replaceText } from './text-search.js';


/** Earlier versions kept per deck; every one is a full copy inside the stored row. */
const undoSteps = 20;

export type DeckRecord = { id?: string; slug?: string; draft: DeckDraft; history: DeckDraft[]; revision: number };
type DeckEdit = DeckEditRequest;
export type DeckDeleteRequest = { deckId: string; workspaceId: string; expectedRevision: number };
/** Move a deck out of active storage using a compare-and-swap on its revision. */
export type DeckTrashPort = (target: DeckDeleteRequest) => boolean;


function reply(id: string, { id: canonicalId, slug, draft, history, revision }: DeckRecord): SlideDeck {
  return { ...draft, id: canonicalId ?? id, ...(slug && { slug }), revision, canUndo: history.length > 0 };
}

export interface DeckPersistence {
  read(input: { id: string }): DeckRecord | undefined;
  list(): DeckSummary[];
  delete?(target: DeckTarget): boolean;
  insert(id: string, draft: DeckDraft): void;
  update(target: DeckTarget, draft: DeckDraft, history: DeckDraft[]): boolean;
}
export type DeckSanitizer = { sanitizeSlide(content: DeckSlide['content']): DeckSlide['content']; sanitizeStyle(style: DeckStyle): DeckStyle };

/** Only a change that adds slides is held to the host's limit, so a deck already over it can still be edited. */
function assertSlideLimit(count: number, previous: number, limit = Infinity) {
  if (count > previous && count > limit) {
    throw new OfficeError('invalid-data', `A deck can have at most ${limit} slides. This change would make ${count}.`);
  }
}

function staleDelete() {
  return new OfficeError('stale-delete-revision', 'This deck changed. Load the latest revision before deleting it.');
}

function staleDeck() {
  return new OfficeError('stale-revision', 'This deck changed. Load the latest revision before applying your edit.');
}

function newSlide(newId: () => string, sanitizeSlide: DeckSanitizer['sanitizeSlide'], content: DeckSlide['content']): DeckSlide {
  return { id: newId(), content: sanitizeSlide(content) };
}

function indexOf(slides: DeckSlide[], id: string) {
  const index = slides.findIndex((slide) => slide.id === id);
  if (index < 0) throw new OfficeError('invalid-data', 'This slide is unavailable.');
  return index;
}

function patchSlide(sanitizeSlide: DeckSanitizer['sanitizeSlide'], previous: DeckSlide['content'], patch: SlidePatch) {
  const base = patch.layout && patch.layout !== previous.layout
    ? blankSlide(patch.layout, previous.title, previous.notes) : previous;
  const parsed = slideContent.safeParse({ ...base, ...patch });
  if (!parsed.success) throw new OfficeError('invalid-data', 'Use fields supported by the selected slide layout.');
  return sanitizeSlide(parsed.data);
}

function moveSlide(slides: DeckSlide[], index: number, edit: Extract<DeckEdit, { type: 'move_slide' | 'move_to' }>) {
  const next = edit.type === 'move_to' ? edit.position - 1 : index + (edit.direction === 'up' ? -1 : 1);
  if (next >= slides.length && edit.type === 'move_to') throw new OfficeError('invalid-data', 'Choose a position within the deck.');
  if (next < 0 || next >= slides.length) return;
  const [slide] = slides.splice(index, 1);
  slides.splice(next, 0, slide!);
}

function editSlides(newId: () => string, sanitizeSlide: DeckSanitizer['sanitizeSlide'], slides: DeckSlide[], edit: Extract<DeckEdit, { slideId: string }>) {
  const index = indexOf(slides, edit.slideId);
  const slide = slides[index]!;
  switch (edit.type) {
    case 'update_slide': slides[index] = { ...slide, content: patchSlide(sanitizeSlide, slide.content, edit.patch) }; break;
    case 'remove_slide':
      if (slides.length === 1) throw new OfficeError('invalid-data', 'A deck needs at least one slide.');
      slides.splice(index, 1);
      break;
    case 'duplicate_slide':
      slides.splice(index + 1, 0, newSlide(newId, sanitizeSlide, slide.content));
      break;
    default: moveSlide(slides, index, edit);
  }
}

function applyStyle(sanitizeStyle: DeckSanitizer['sanitizeStyle'], patch: z.infer<typeof deckStylePatch>, base: DeckStyle = defaultDeckStyle) {
  const merged = deckStyle.safeParse({ ...base, ...patch, colors: { ...base.colors, ...patch.colors }, fonts: { ...base.fonts, ...patch.fonts } });
  if (!merged.success) throw new OfficeError("invalid-data", "Use valid colors, fonts, and spacing for the deck style.");
  return sanitizeStyle(merged.data);
}

function addSlide(newId: () => string, sanitizeSlide: DeckSanitizer['sanitizeSlide'], slides: DeckSlide[], { position, afterSlideId, slide }: Extract<DeckEdit, { type: 'add_slide' }>) {
  if (afterSlideId && position !== undefined) throw new OfficeError('invalid-data', 'Use either position or afterSlideId.');
  if (position !== undefined && position > slides.length + 1) throw new OfficeError('invalid-data', 'Choose a position within the deck or immediately after its last slide.');
  const index = position !== undefined ? position - 1 : afterSlideId ? indexOf(slides, afterSlideId) + 1 : slides.length;
  slides.splice(index, 0, newSlide(newId, sanitizeSlide, slide));
}

function replacedDraft(sanitizeSlide: DeckSanitizer['sanitizeSlide'], draft: DeckDraft, edit: Extract<DeckEdit, { type: 'replace_text' }>): DeckDraft {
  const { slides, replaced } = replaceText(draft, edit);
  if (!replaced) throw new OfficeError('invalid-data', `No slide text matches "${edit.find}". Check the spelling, or use deck.find.`);
  return { ...draft, slides: slides.map(slide => ({ ...slide, content: sanitizeSlide(slide.content) })) };
}

function nextDraft(newId: () => string, { sanitizeSlide, sanitizeStyle }: DeckSanitizer, draft: DeckDraft, edit: Exclude<DeckEdit, { type: 'undo' | 'restore' }>): DeckDraft {
  if (edit.type === 'rename') return { ...draft, title: edit.title };
  if (edit.type === 'apply_theme') return { ...draft, theme: edit.theme };
  if (edit.type === 'set_style') return { ...draft, style: applyStyle(sanitizeStyle, edit.style, draft.style) };
  if (edit.type === 'replace_text') return replacedDraft(sanitizeSlide, draft, edit);
  const slides = [...draft.slides];
  if (edit.type === 'add_slide') addSlide(newId, sanitizeSlide, slides, edit);
  else editSlides(newId, sanitizeSlide, slides, edit);
  return { ...draft, slides };
}


function restoreDraft(history: DeckDraft[], version: number) {
  // Positions match the newest-first history list and are meaningful only at the checked revision.
  const draft = history[history.length - 1 - version];
  if (!draft) throw new OfficeError('invalid-data', 'This earlier version is unavailable.');
  return draft;
}

function checkedRecord(record: DeckRecord, revision: number) {
  if (record.revision !== revision) throw staleDeck();
  return record;
}

function deckDraftOperations(newId: () => string, { sanitizeSlide, sanitizeStyle }: DeckSanitizer) {
  return {
    newSlide: (content: DeckSlide['content']) => newSlide(newId, sanitizeSlide, content),
    applyStyle: (style: z.infer<typeof deckStylePatch>) => applyStyle(sanitizeStyle, style),
    nextDraft: (draft: DeckDraft, edit: Exclude<DeckEdit, { type: 'undo' | 'restore' }>) => nextDraft(newId, { sanitizeSlide, sanitizeStyle }, draft, edit),
  };
}

export function createDeckStore({ storage, changed, newId, sanitizer, workspaceId = 'default', maxSlides, trash }: {
  storage: DeckPersistence; changed: () => void; newId: () => string; sanitizer: DeckSanitizer; workspaceId?: string;
  /** The most slides a new slide may bring a deck to; no limit when left out. */
  maxSlides?: number | undefined;
  trash?: DeckTrashPort | undefined;
}) {
  const { newSlide, applyStyle, nextDraft } = deckDraftOperations(newId, sanitizer);
  const read = (target: { id: string }) => {
    const record = storage.read(target);
    if (!record) throw new OfficeError('not-found', 'This deck is unavailable.');
    return record;
  };
  function validateCreate({ slides }: z.infer<typeof deckCreate>) {
    if (!slides) return;
    assertSlideLimit(slides.length, 0, maxSlides);
    for (const slide of slides) {
      if (!slideContent.safeParse(sanitizer.sanitizeSlide(slide)).success) {
        throw new OfficeError('invalid-data', 'An imported slide exceeds the slide size limit.');
      }
    }
  }
  const create = ({ title, theme = 'paper', style, slides = [blankSlide(style ? 'html' : 'title', title)] }: z.infer<typeof deckCreate>,
    authorize?: (draft: DeckDraft) => void) => {
    assertSlideLimit(slides.length, 0, maxSlides);
    const id = newId();
    const draft: DeckDraft = { title, theme, slides: slides.map(newSlide), ...(style && { style: applyStyle(style) }) };
    authorize?.(draft);
    storage.insert(id, draft);
    changed();
    return reply(id, read({ id }));
  };
  const commit = ({ id, revision }: DeckTarget, draft: DeckDraft, history: DeckDraft[]) => {
    if (!storage.update({ id, revision }, draft, history)) throw staleDeck();
    changed();
    return reply(id, read({ id }));
  };
  const get = ({ id }: { id: string }) => reply(id, read({ id }));
  const history = (target: DeckTarget): DeckVersion[] => {
    const { history } = checkedRecord(read(target), target.revision);
    // The editor needs an outline. Full slide bodies stay in storage until a version is restored.
    return history.toReversed().map(({ title, slides }) => ({
      title, slides: slides.map(({ id, content: { title, layout, notes } }) => ({ id, title, layout, notes })),
    }));
  };
  const edit = (change: DeckEdit, authorize?: (next: DeckDraft, previous: DeckDraft) => void) => {
    const record = checkedRecord(read(change), change.revision);
    const { draft, history, revision } = record;
    if (change.type === 'undo') {
      // The persistence adapter may retain the returned record in memory.
      const previous = history.at(-1);
      if (!previous) throw new OfficeError('invalid-data', 'There are no deck changes to undo.');
      return commit({ id: record.id ?? change.id, revision }, previous, history.slice(0, -1));
    }
    const next = change.type === 'restore' ? restoreDraft(history, change.version) : nextDraft(draft, change);
    assertSlideLimit(next.slides.length, draft.slides.length, maxSlides);
    authorize?.(next, draft);
    if (JSON.stringify(next) === JSON.stringify(draft)) return reply(change.id, record);
    return commit({ id: record.id ?? change.id, revision }, next, [...history, draft].slice(-undoSteps));
  };
  function deleteDeck({ deckId, workspaceId: requestedWorkspace, expectedRevision }: DeckDeleteRequest) {
    // A store bound to one workspace must never resolve a deck for another.
    if (requestedWorkspace !== workspaceId) throw new OfficeError('not-found', 'This deck is unavailable.');
    // Legacy persistence adapters can still open and edit decks without supporting deletion.
    if (!storage.delete && !trash) throw new OfficeError('missing-capability', 'This deck store does not support deletion.');
    const record = read({ id: deckId });
    if (record.revision !== expectedRevision) throw staleDelete();
    const id = record.id ?? deckId;
    // Compare and delete atomically even if another writer edits the deck after the read.
    // The chosen adapter must do both, whether it moves the deck to the trash or deletes it.
    const deleted = trash ? trash({ deckId: id, workspaceId, expectedRevision }) : storage.delete!({ id, revision: expectedRevision });
    if (!deleted) throw staleDelete();
    changed();
  }
  return { list: storage.list, get, history, create, validateCreate, edit, deleteDeck, get workspaceId() { return workspaceId; } };
}

export type DeckStore = ReturnType<typeof createDeckStore>;
