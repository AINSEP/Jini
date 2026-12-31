import { isStaleChunkError } from '@jini-ai/core/stale-chunk';
import { useRef, useState } from 'react';
import { blankSlide, type SlideContent, type SlideDeck, type SlideLayout } from '../../slides.js';
import { slideError } from './live-decks.js';
import type { SlideStep } from './slide-writer.js';

type Draft = {
  revision: number; id: string; base: SlideContent; content: SlideContent;
  /** The content before each change that Undo takes back, oldest first. */
  steps: SlideContent[];
  /** Where the last change was made. */
  place: string | undefined;
};

const parts = (content: SlideContent) => new Map(Object.entries(content).flatMap(([key, value]) =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? Object.entries(value).map(([inner, part]) => [`${key}.${inner}`, JSON.stringify(part)] as const)
    : [[key, JSON.stringify(value)] as const]));

/** In HTML, how many tags come before a change tells one run of text from another. */
function tagsBeforeChange(before: string, after: string) {
  let at = 0;
  while (at < before.length && before[at] === after[at]) at += 1;
  return before.slice(0, at).split('<').length;
}

/** What a change touched, so that typing in one place undoes together. A new layout is always its own step. */
function changedPlace(before: SlideContent, after: SlideContent) {
  if (before.layout !== after.layout) return undefined;
  const was = parts(before);
  const is = parts(after);
  const changed = [...new Set([...was.keys(), ...is.keys()])].filter((key) => was.get(key) !== is.get(key));
  const run = before.layout === 'html' && after.layout === 'html' && before.html !== after.html
    ? `@${tagsBeforeChange(before.html, after.html)}` : '';
  return `${changed.join()}${run}`;
}

export function useDeckAction() {
  const lock = useRef<Promise<unknown>>(undefined);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [chunkFailed, setChunkFailed] = useState(false);
  // Counts finished actions: a fast action can start and finish without rendering `pending`.
  const [settled, setSettled] = useState(0);
  const run = async (work: () => Promise<unknown>) => {
    if (lock.current) return;
    setPending(true);
    clear();
    try { await (lock.current = work()); }
    catch (problem) {
      // Retain the chunk classification after the async export action catches the rejection.
      setChunkFailed(isStaleChunkError(problem));
      setError(slideError(problem, 'Could not complete this deck action.'));
    }
    finally { lock.current = undefined; setPending(false); setSettled((count) => count + 1); }
  };
  function clear() {
    setError('');
    setChunkFailed(false);
  }
  return { pending, error, chunkFailed, settled, locked: () => Boolean(lock.current), inFlight: () => lock.current, run, clear };
}

function rebaseSlide(draft: Draft | undefined, deck: SlideDeck) {
  if (!draft || draft.revision === deck.revision) return draft;
  const base = deck.slides.find(({ id }) => id === draft.id)?.content;
  if (!base || JSON.stringify(base) !== JSON.stringify(draft.base)) return draft;
  return { ...draft, base, revision: deck.revision };
}

/** The draft after one more change. Typing on in the same place extends the current undo step. */
function nextDraft({ revision, id, base, steps, place: last }: Draft, previous: SlideContent, content: SlideContent, step?: SlideStep): Draft {
  // A moved box says which step it belongs to: by its source alone, moving it reads like typing in it.
  const place = step ? step.place : changedPlace(previous, content);
  const merged = place !== undefined && place === last;
  return { revision, id, base, content, steps: merged ? steps : [...steps, previous], place };
}

export function useSlideDraft(deck: SlideDeck) {
  // The current slide is held by id, so moves and changes made elsewhere cannot switch it.
  const [selected, select] = useState(deck.slides[0]!.id);
  const [local, setDraft] = useState<Draft>();
  // What each slide held in the layouts it was switched away from, so switching back restores it.
  const layouts = useRef(new Map<string, SlideContent>());
  const draft = rebaseSlide(local, deck);
  const index = Math.max(0, deck.slides.findIndex(({ id }) => id === (draft?.id ?? selected)));
  const slide = deck.slides[index]!;
  // A removed slide gives way to the first one; hold that one by id too.
  if (!draft && slide.id !== selected) select(slide.id);
  const isStale = draft !== undefined && draft.revision !== deck.revision;
  const edit = (content: SlideContent, step?: SlideStep) => {
    if (!isStale && JSON.stringify(slide.content) === JSON.stringify(content)) {
      setDraft(undefined);
      return;
    }
    const previous = draft?.content ?? slide.content;
    // A space typed at the end of HTML text changes nothing yet, and must not end the step it belongs to.
    if (JSON.stringify(previous) === JSON.stringify(content)) return;
    setDraft(nextDraft(draft ?? { revision: deck.revision, id: slide.id, base: slide.content, content: slide.content, steps: [], place: undefined }, previous, content, step));
  };
  const undo = () => {
    if (!draft) return;
    // The first step is the slide as saved, so going back to it leaves nothing to save.
    if (draft.steps.length <= 1) {
      setDraft(undefined);
      return;
    }
    setDraft({ ...draft, content: draft.steps.at(-1)!, steps: draft.steps.slice(0, -1), place: undefined });
  };
  /** The slide in another layout: what it held there before, or blank. Its title and notes stay as they are now. */
  const inLayout = (layout: SlideLayout) => {
    const now = draft?.content ?? slide.content;
    if (now.layout === layout) return now;
    const id = draft?.id ?? slide.id;
    layouts.current.set(`${id}:${now.layout}`, now);
    const kept = layouts.current.get(`${id}:${layout}`);
    return kept ? { ...kept, title: now.title, notes: now.notes } : blankSlide(layout, now.title, now.notes);
  };
  return { slide, index, select, draft, isStale, edit, undo, inLayout, discard: () => setDraft(undefined) };
}
