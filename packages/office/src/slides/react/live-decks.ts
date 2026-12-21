import type { DocumentsUi } from './ports.js';
import { useCallback, useEffect, useState } from 'react';
import type { DecksBridge, DeckSummary, SlideDeck } from '../../slides.js';

export function slideError(error: unknown, fallback: string) {
  return error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': Error: /u, '') : fallback;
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

function isDeckAddress(deck: SlideDeck | undefined, address: string) {
  return deck?.id === address || deck?.slug === address;
}

export function useDeck(ui: DocumentsUi, bridge: DecksBridge | undefined, id: string, type: 'get' | 'open' = 'get') {
  const { invoke } = ui;
  const read = useCallback((port: DecksBridge) =>
    type === 'open' ? invoke('deck.open', { id }) : port.request({ type: 'get', id }), [id, type]);
  const { value, error } = useDeckRead<SlideDeck>(bridge, read, 'Could not load this deck.');
  const [written, setWritten] = useState<SlideDeck>();
  const deck = written?.id === id && (value?.id !== id || written.revision > value.revision) ? written : value;
  return { deck: isDeckAddress(deck, id) ? deck : undefined, error, setWritten };
}

export function useDeckList(bridge?: DecksBridge) {
  const read = useCallback((port: DecksBridge) => port.request({ type: 'list' }), []);
  return useDeckRead<DeckSummary[]>(bridge, read, 'Could not load decks.');
}
