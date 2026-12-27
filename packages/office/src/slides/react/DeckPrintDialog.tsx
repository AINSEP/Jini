import { useEffect, useState } from 'react';
import { loadBrowserChunk } from '@jini-ai/core/stale-chunk';
import type { SlideDeck } from '../../slides.js';
import { slideError } from './live-decks.js';
import { SlideModal } from './SlideModal.js';
import type { DocumentsUi, Translate } from './ports.js';

function usePrintableDeck(ui: DocumentsUi, deck: SlideDeck) {
  const [state, setState] = useState<{ url?: string; error?: string }>({});
  useEffect(() => {
    let active = true;
    let url: string | undefined;
    void loadBrowserChunk(() => import('./delivery.js'), window).then(({ loadDeckExport }) => loadDeckExport(ui, deck, 'pdf'))
      .then(({ blob }) => {
        // Closing the preview during rendering must not leave a document URL behind.
        if (!active) return;
        url = URL.createObjectURL(blob);
        setState({ url });
      }).catch((error: unknown) => {
        if (active) setState({ error: slideError(error, 'Could not prepare this deck for printing.') });
      });
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [ui, deck]);
  return state;
}

export function DeckPrintDialog({ ui, t, deck, close, usePrintableDeckHook = usePrintableDeck }: {
  ui: DocumentsUi; t: Translate; deck: SlideDeck; close(): void; usePrintableDeckHook?: typeof usePrintableDeck;
}) {
  // Keep this preview tied to the saved revision the user chose to print.
  const [snapshot] = useState(deck);
  const { url, error } = usePrintableDeckHook(ui, snapshot);
  const title = t('Print preview');
  return <SlideModal ui={ui} title={title} onClose={close} className="jini-office-slide-grid-dialog">
    <h2>{title}</h2>
    {error && <p role="alert">{t(error)}</p>}
    {!url && !error && <p role="status">{t('Preparing slides for printing…')}</p>}
    {url && <>
      <a href={url} target="_blank" rel="noopener">{t('Open printable PDF')}</a>
      <iframe className="jini-office-slide-print-preview" title={title} src={url} />
    </>}
  </SlideModal>;
}
