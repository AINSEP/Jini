import type { DocumentsUi, Translate } from './ports.js';
import { useCallback, useEffect, useState } from 'react';
import type { DecksBridge, DeckSummary, SlideDeck } from '../../slides.js';

export function slideError(error: unknown, fallback: string) {
  return error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': Error: /u, '') : fallback;
}

const saveLimitMs = 10_000;
const saveTimeout = 'OFFICE_SAVE_TIMEOUT';

/**
 * Rejects when a save hangs, so nothing waits for it forever. The request itself goes on: it carries
 * the revision it was based on, so the server refuses it once a newer edit is saved.
 */
export async function limitSave(saving: Promise<unknown>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(Object.assign(
      new Error('Saving took too long, so your last changes may be missing.'), { code: saveTimeout },
    )), saveLimitMs);
  });
  try { await Promise.race([saving, late]); }
  finally { clearTimeout(timer); }
}

/** A save that ran out of time may still have worked, so only a real failure says "not saved". */
export function leaveSaveText({ problem, title, t }: { problem: unknown; title: string; t: Translate }) {
  const reason = t(slideError(problem, ''));
  const timedOut = problem instanceof Error && 'code' in problem && problem.code === saveTimeout;
  return `${title}: ${timedOut ? reason : `${t('Your last slide changes were not saved.')} ${reason}`}`.trim();
}

const leaveSaves = new WeakMap<DecksBridge, Set<Promise<void>>>();

/** Makes the next open of a deck wait for the edits its last editor is still saving. */
export function trackLeaveSave(bridge: DecksBridge, saving: Promise<void>) {
  const pending = leaveSaves.get(bridge) ?? new Set();
  leaveSaves.set(bridge, pending.add(saving));
  const done = () => { pending.delete(saving); };
  void saving.then(done, done);
}

type ReadResult<T> = { value?: T; error: string };

function useDeckRead<T>(bridge: DecksBridge | undefined, read: (bridge: DecksBridge) => Promise<T>, fallback: string) {
  const [state, setState] = useState<ReadResult<T>>({ error: '' });
  useEffect(() => {
    if (!bridge) return;
    let active = true;
    let sequence = 0;
    const refresh = () => {
      const request = ++sequence;
      void read(bridge).then((value) => {
        if (active && request === sequence) setState({ value, error: '' });
      }).catch((error: unknown) => {
        if (active && request === sequence) setState((previous) => ({ ...previous, error: slideError(error, fallback) }));
      });
    };
    const off = bridge.onChanged({ listener: refresh });
    const resumed = () => { if (!document.hidden) refresh(); };
    document.addEventListener('visibilitychange', resumed);
    refresh();
    return () => { active = false; off(); document.removeEventListener('visibilitychange', resumed); };
  }, [bridge, read, fallback]);
  return state;
}

export function useDeck(ui: DocumentsUi, bridge: DecksBridge | undefined, id: string, type: 'get' | 'open' = 'get') {
  const { invoke } = ui;
  // Kept with the address it was read for: renaming a deck changes its slug, so the reply may name another one.
  const read = useCallback(async (port: DecksBridge) => {
    if (type === 'get') return { address: id, deck: await port.request({ type, id }) };
    await Promise.allSettled(leaveSaves.get(port) ?? []);
    return { address: id, deck: await invoke('deck.open', { id }) };
  }, [id, type]);
  const { value, error } = useDeckRead(bridge, read, 'Could not load this deck.');
  const [written, setWritten] = useState<SlideDeck>();
  const loaded = value?.address === id ? value.deck : undefined;
  // The id to match comes from the loaded deck, because the address can be a slug.
  const current = written?.id === (loaded?.id ?? id) && (!loaded || written.revision > loaded.revision);
  return { deck: current ? written : loaded, error, setWritten };
}

export function useDeckList(bridge?: DecksBridge) {
  const read = useCallback((port: DecksBridge) => port.request({ type: 'list' }), []);
  return useDeckRead<DeckSummary[]>(bridge, read, 'Could not load decks.');
}
