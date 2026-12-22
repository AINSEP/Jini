import { useDeckEditor, useDeckInternals } from './useDeckEditor.js';

/** Saved state, or the draft's Save and Discard buttons. */
export function DeckStatus({ useDeckEditorHook = useDeckEditor, useDeckInternalsHook = useDeckInternals }: {
  useDeckEditorHook?: typeof useDeckEditor; useDeckInternalsHook?: typeof useDeckInternals;
}) {
  const { draft, pending, saveSlide, discardDraft } = useDeckEditorHook();
  const { useT } = useDeckInternalsHook().ui;
  const t = useT();
  if (!draft) return <p role="status" className="jini-office-slide-hint">{t('Saved')}</p>;
  const { stale } = draft;
  // One block, so the reason and both buttons stay on screen together while a draft is open.
  return <div className="jini-office-slide-unsaved">
    {/* Export reads the saved revision. Keep the reason visible even when disabled buttons cannot receive focus. */}
    {!stale && !pending && <p role="status" className="jini-office-slide-hint">{t('Export is unavailable while you have unsaved edits. Choose Save slide to export your changes.')}</p>}
    {stale && <p role="status" className="jini-office-slide-conflict">{t('The saved deck changed. Your draft is still visible. Copy any edits you want to keep before loading the latest slide.')}</p>}
    <div className="jini-office-slide-actions">
      <button type="button" className="jini-office-button is-primary" onClick={() => void saveSlide()} disabled={pending || stale}>{t('Save slide')}</button>
      <button type="button" className="jini-office-button" disabled={pending} onClick={discardDraft}>
        {stale ? t('Load latest slide') : t('Discard edits')}
      </button>
    </div>
  </div>;
}
