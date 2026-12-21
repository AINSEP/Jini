import type { DocumentsUi } from '../ports.js';
import { pdfSigningKinds, pdfSigningLabels, type PdfSigningKind, type PdfSigningSuggestion } from '@jini-ai/office/pdf';
import { signingDragType } from './PdfSigningPage.js';

const fieldIcons: Record<PdfSigningKind, string> = {
  signature: 'quill-pen-line', initials: 'font-size-2', date: 'calendar-line',
  name: 'user-line', text: 'text', checkbox: 'checkbox-line', email: 'mail-line',
};

type Palette = {
  signer: string; required: boolean; setRequired: (value: boolean) => void; disabled: boolean;
  placement?: PdfSigningKind | undefined; select: (kind?: PdfSigningKind) => void; place: () => void; setDragging: (dragging: boolean) => void;
  detect: () => void; detectingDisabled: boolean; firstField: boolean;
};

export function SigningPalette({ ui, signer, required, setRequired, disabled, placement, select, place, detect, detectingDisabled, firstField, setDragging }: Palette & { ui: DocumentsUi }) {
  const { useT, IconButton } = ui;
  const t = useT();
  return <div className="jini-office-sign-palette">
    <div className="jini-office-sign-palette-head">
      <h3>{t('Add a field')}</h3>
      <IconButton icon="magic-line" label={t('Detect signing fields')} disabled={detectingDisabled} onClick={detect} />
    </div>
    <div className="jini-office-sign-palette-grid" role="group" aria-label={t('Signing field palette')}>
      {pdfSigningKinds.map((kind) => <IconButton key={kind} className="jini-office-icon-button jini-office-sign-palette-tab"
        label={t(pdfSigningLabels[kind])} icon={fieldIcons[kind]} draggable={!disabled && Boolean(signer || kind === 'signature' || kind === 'initials')}
        disabled={disabled || (!signer && kind !== 'signature' && kind !== 'initials')} aria-pressed={placement === kind} onClick={() => select(placement === kind ? undefined : kind)}
        onDragStart={(event) => {
          event.dataTransfer.setData(signingDragType, kind);
          event.dataTransfer.effectAllowed = 'copy';
          setDragging(true);
        }} onDragEnd={() => setDragging(false)} />)}
    </div>
    {firstField && <p className="jini-office-sign-hint">{t('Drag a field onto the PDF or select a field and click the page.')}</p>}
    {placement && <label className="jini-office-sign-check"><input type="checkbox" checked={required} disabled={disabled}
      onChange={(event) => setRequired(event.currentTarget.checked)} />{t('Required for new fields')}</label>}
    {placement && <div className="jini-office-pdf-controls">
      <button type="button" className="jini-office-button" disabled={disabled} onClick={place}>{t('Place in center')}</button>
      <IconButton icon="close-line" label={t('Cancel placement')} onClick={() => select(undefined)} />
    </div>}
  </div>;
}

type Review = {
  suggestions: PdfSigningSuggestion[]; selected: Set<number>; toggle: (index: number) => void; go: (page: number) => void;
  busy: boolean; canAddDate: boolean; accept: () => void; close: () => void;
};

export function SigningReview({ ui, suggestions, selected, toggle, go, busy, canAddDate, accept, close }: Review & { ui: DocumentsUi }) {
  const { useFormats, IconButton, Glyph } = ui;
  const { t, number } = useFormats();
  return <fieldset className="jini-office-sign-review">
    <legend>{t('Review detected signing fields')}</legend>
    {!canAddDate && suggestions.some(({ kind }) => kind === 'date') && <p>{t('Set a signer to add a detected date field.')}</p>}
    <ul>{suggestions.map(({ page, label, kind }, i) => <li key={i}>
      <label className="jini-office-sign-check"><input type="checkbox" checked={selected.has(i)} disabled={busy || (kind === 'date' && !canAddDate)} onChange={() => toggle(i)} />
        {t('{label} · Page {page}', { label: label || t(pdfSigningLabels[kind]), page: number(page) })}</label>
      <IconButton icon="arrow-right-up-line" label={t('Go to page {page}', { page: number(page) })} onClick={() => go(page)} />
    </li>)}</ul>
    <div className="jini-office-pdf-controls">
      <button type="button" className="jini-office-button is-primary" disabled={busy || !selected.size} onClick={accept}>
        <Glyph name="add-line" size={16} />{t('Add selected fields')}</button>
      <IconButton icon="close-line" label={t('Dismiss suggestions')} disabled={busy} onClick={close} />
    </div>
  </fieldset>;
}
