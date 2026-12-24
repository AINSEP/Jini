import { reloadCurrentTab, staleChunkTitle, STALE_CHUNK_MESSAGE } from '@jini-ai/core/stale-chunk';
import type { useDeckAction } from './deck-state.js';
import type { DocumentsUi } from './ports.js';

function DeckActionError({ action, t }: { action: ReturnType<typeof useDeckAction>; t: ReturnType<DocumentsUi['useT']> }) {
  // An expired export chunk needs a fresh page, which only the person may start.
  if (action.chunkFailed) return <div className="jini-kit-error jini-office-slide-notice" role="alert">
    <p className="jini-kit-error-text">{staleChunkTitle(undefined, typeof document === 'undefined' ? undefined : document)}</p>
    <p>{t(STALE_CHUNK_MESSAGE)}</p>
    <button type="button" className="jini-office-button jini-kit-error-retry" onClick={() => reloadCurrentTab(window)}>{t('Reload')}</button>
  </div>;
  return action.error && <p className="jini-office-slide-error" role="alert">{t(action.error)}</p>;
}

/** The drop hint, action error and progress line, present in every layout. */
export function DeckNotices({ ui, action, droppable, over }: {
  ui: DocumentsUi; action: ReturnType<typeof useDeckAction>; droppable: boolean; over: boolean;
}) {
  const { useT, FileDropHint } = ui;
  const t = useT();
  return <>
    {droppable && over && <FileDropHint label={t('Drop an image to add a slide')} over={over} busy={action.pending && over} />}
    <DeckActionError action={action} t={t} />
    {action.pending && <div className="jini-office-slide-progress"><p role="status">{t('Working…')}</p></div>}
  </>;
}
