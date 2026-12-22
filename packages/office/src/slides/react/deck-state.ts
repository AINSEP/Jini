import { isStaleChunkError } from '@jini-ai/core/stale-chunk';
import { useRef, useState } from 'react';
import type { SlideContent, SlideDeck } from '../../slides.js';
import { slideError } from './live-decks.js';

type Draft = { revision: number; id: string; base: SlideContent; content: SlideContent };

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

export function useSlideDraft(deck: SlideDeck) {
  // The current slide is held by id, so moves and changes made elsewhere cannot switch it.
  const [selected, select] = useState(deck.slides[0]!.id);
  const [local, setDraft] = useState<Draft>();
  const draft = rebaseSlide(local, deck);
  const index = Math.max(0, deck.slides.findIndex(({ id }) => id === (draft?.id ?? selected)));
  const slide = deck.slides[index]!;
  // A removed slide gives way to the first one; hold that one by id too.
  if (!draft && slide.id !== selected) select(slide.id);
  const isStale = draft !== undefined && draft.revision !== deck.revision;
  const edit = (content: SlideContent) => {
    if (!isStale && JSON.stringify(slide.content) === JSON.stringify(content)) setDraft(undefined);
    else setDraft({ revision: draft?.revision ?? deck.revision, id: draft?.id ?? slide.id, base: draft?.base ?? slide.content, content });
  };
  return { slide, index, select, draft, isStale, edit, discard: () => setDraft(undefined) };
}
