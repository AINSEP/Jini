import type { DocumentsUi } from './ports.js';
import { useState } from 'react';
import { deckTitle } from '../../slides.js';
import { SlideModal } from './SlideModal.js';
import { slideError } from './live-decks.js';
import { useSidePanel } from './useSidePanel.js';

export function DeckTitleDialog({ ui, useSidePanelHook = useSidePanel, title, onSave, onClose }: {
  title?: string; onSave: (title: string) => Promise<void>; onClose: () => void;
} & { ui: DocumentsUi; useSidePanelHook?: typeof useSidePanel }) {
  const { useT } = ui;
  const t = useT();
  const [value, setValue] = useState(title ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const panel = useSidePanelHook(onClose, busy);
  const heading = title === undefined ? 'New deck' : 'Rename deck';
  const save = async () => {
    if (busy) return;
    const parsed = deckTitle.safeParse(value);
    if (!parsed.success) { setError('Enter a deck title between 1 and 120 characters.'); return; }
    setBusy(true);
    setError('');
    try { await onSave(parsed.data); onClose(); }
    catch (problem) { setError(slideError(problem, 'Could not save the deck title.')); }
    finally { setBusy(false); }
  };
  const form = <form onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <div className="jini-office-slide-dialog-header"><h2>{t(heading)}</h2></div>
      <label>{t('Deck title')}<input autoFocus required maxLength={120} value={value} disabled={busy}
        onChange={(event) => setValue(event.currentTarget.value)} /></label>
      {error && <p role="alert">{t(error)}</p>}
      <div className="jini-office-slide-actions">
        <button type="submit" className="jini-office-button is-primary" disabled={busy || !value.trim()}>{title === undefined ? t('Create deck') : t('Save title')}</button>
        <button type="button" className="jini-office-button" disabled={busy} onClick={onClose}>{t('Cancel')}</button>
      </div>
    </form>;
  if (title !== undefined) return <aside {...panel} className="jini-office-slide-side-form" aria-label={t(heading)}>{form}</aside>;
  return <SlideModal ui={ui} title={t(heading)} onClose={onClose} closeDisabled={busy} onKeyDown={(event) => {
    if (busy && event.key === 'Escape') event.preventDefault();
  }}>{form}</SlideModal>;
}
