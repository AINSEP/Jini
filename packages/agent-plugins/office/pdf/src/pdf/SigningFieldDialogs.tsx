import type { DocumentsUi } from '../ports.js';
import { useState } from 'react';
import { formatPdfSigningDate, pdfSigningDateFormats, pdfSigningLabels, type PdfSignatureAppearance, type PdfSigningField, type PdfSigningFieldInput } from '@jini-ai/office/pdf';
import type { PdfSigningChange } from '@jini-ai/office/pdf';
import { SignaturePreview } from './SignatureDialog.js';
import { pdfErrorText } from './pdf-errors.js';
import { useSidePanel } from './side-panel.js';
import { SigningDialog } from './signing-dialog.js';

type BaseProps = { field: PdfSigningField; busy: boolean; error: string; close: () => void };
export function fieldInput({ kind, signer, required, page, x, y, width, height, label, dateFormat }: PdfSigningField): PdfSigningFieldInput {
  return { kind, signer, required, page, x, y, width, height, label, dateFormat };
}

export type FieldSettingsDraft = Pick<PdfSigningFieldInput, 'signer' | 'required' | 'dateFormat'>;

export function EditSigningField({ ui, field, close, busy, error, change, draft, update }: BaseProps & {
  change: (change: PdfSigningChange) => void; draft: FieldSettingsDraft; update: (draft: FieldSettingsDraft) => void; ui: DocumentsUi;
}) {
  const { useT, IconButton } = ui;
  const t = useT();
  const { signer, required, dateFormat } = draft;
  const completed = Boolean(field.value);
  const requiredSigner = field.kind !== 'signature' && field.kind !== 'initials';
  const panel = useSidePanel(close, busy);
  return <aside {...panel} className="jini-office-sign-settings" aria-label={t('Field settings')}>
    <h2>{t('{label} · Page {page}', { label: t(pdfSigningLabels[field.kind]), page: field.page })}</h2>
    <form className="jini-office-sign-form" onSubmit={(event) => {
      event.preventDefault();
      change({ action: 'edit', fieldId: field.id, field: { ...fieldInput(field), signer, required, dateFormat: field.kind === 'date' ? dateFormat : undefined } });
    }}>
      <label>{t('Assigned signer')} <input value={signer} onChange={(event) => update({ ...draft, signer: event.currentTarget.value })} maxLength={120} required={requiredSigner} disabled={completed || busy} /></label>
      {field.kind === 'date' && <label>{t('Date format')} <select value={dateFormat ?? ''} disabled={completed || busy}
        onChange={(event) => update({ ...draft, dateFormat: pdfSigningDateFormats.find(format => format === event.currentTarget.value) })}>
        <option value="">{t('Local date format')}</option>
        {pdfSigningDateFormats.map((format) => <option key={format}>{format}</option>)}
      </select></label>}
      <label className="jini-office-sign-check"><input type="checkbox" checked={required} onChange={(event) => update({ ...draft, required: event.currentTarget.checked })} disabled={completed || busy} /> {t('Required')}</label>
      {completed && <p>{t('Clear the applied value to edit or remove this field.')}</p>}
      {error && <p role="alert">{pdfErrorText(error, t)}</p>}
      <EditFieldActions {...{ t, field, busy, close, change, completed, IconButton }} signerRequired={requiredSigner} signer={signer} />
    </form>
  </aside>;
}

function EditFieldActions({ t, IconButton, field, busy, close, change, completed, signerRequired, signer }: Omit<BaseProps, 'error'> & {
  t: ReturnType<DocumentsUi['useT']>; IconButton: DocumentsUi['IconButton']; change: (change: PdfSigningChange) => void;
  completed: boolean; signerRequired: boolean; signer: string;
}) {
  return <div className="jini-office-pdf-controls">
    {!completed && <IconButton className="jini-office-icon-button is-danger jini-office-sign-remove" icon="delete-bin-line" label={t('Remove field')}
      disabled={busy} onClick={() => change({ action: 'remove', fieldId: field.id })} />}
    <button type="button" className="jini-office-button" disabled={busy} onClick={close}>{t('Cancel')}</button>
    {completed
      ? <button type="button" className="jini-office-button is-primary" disabled={busy} onClick={() => change({ action: 'clear', fieldId: field.id })}>{t('Clear value')}</button>
      : <button className="jini-office-button is-primary" disabled={busy || (signerRequired && !signer.trim())}>{t('Save field')}</button>}
  </div>;
}

type ApplyProps = BaseProps & { appearance?: PdfSignatureAppearance | undefined; apply: (change: PdfSigningChange) => void; adopt: () => void };

function ApplyInput({ ui, field, appearance, adopt, text, checked, setText, setChecked, busy, date, pickDate }: Pick<ApplyProps, 'field' | 'appearance' | 'adopt' | 'busy'> & {
  text: string; checked: boolean; setText: (text: string) => void; setChecked: (checked: boolean) => void;
  date: string; pickDate: (date: string) => void;
} & { ui: DocumentsUi }) {
  const { useT, Glyph } = ui;
  const t = useT();
  switch (field.kind) {
    case 'signature':
    case 'initials':
      return appearance ? <div className="jini-office-sign-apply-preview"><SignaturePreview ui={ui} appearance={appearance} initials={field.kind === 'initials'} /></div>
        : <button type="button" className="jini-office-button" disabled={busy} onClick={adopt}><Glyph name="quill-pen-line" size={16} />{t('Adopt signature and initials')}</button>;
    case 'text':
      return <label>{t('Text')} <input required maxLength={300} value={text} onChange={(event) => setText(event.currentTarget.value)} /></label>;
    case 'email':
      return <label>{t('Email')} <input type="email" required maxLength={300} value={text} onChange={(event) => setText(event.currentTarget.value)} /></label>;
    case 'checkbox':
      return <label className="jini-office-sign-check"><input type="checkbox" checked={checked} onChange={(event) => setChecked(event.currentTarget.checked)} /> {t('Checked')}</label>;
    case 'date':
      return <>
        <label>{t('Choose a date')} <input type="date" max="9999-12-31" value={date} disabled={busy} onChange={event => pickDate(event.currentTarget.value)} /></label>
        <label>{t('Date signed')} <input required maxLength={100} value={text} disabled={busy} onChange={event => {
          pickDate('');
          setText(event.currentTarget.value);
        }} /></label>
      </>;
    case 'name':
      return <p>{field.signer}</p>;
  }
}

function makeApply(field: PdfSigningField, appearance: PdfSignatureAppearance | undefined, text: string, checked: boolean): PdfSigningChange {
  return { action: 'apply', fieldId: field.id,
    ...(appearance ? { appearance } : {}), ...(['text', 'email', 'date'].includes(field.kind) ? { text } : {}), ...(field.kind === 'checkbox' ? { checked } : {}) };
}

function markAction(kind: 'signature' | 'initials') {
  return kind === 'signature' ? 'Apply signature' : 'Apply initials';
}

function applyButton({ field, appearance, text, checked, busy }: Pick<ApplyProps, 'field' | 'appearance' | 'busy'> & { text: string; checked: boolean }) {
  const { kind, required } = field;
  if (kind === 'signature' || kind === 'initials') return { disabled: busy || !appearance, label: markAction(kind) };
  const blocked = kind === 'checkbox' ? required && !checked : kind !== 'name' && !text.trim();
  return { disabled: busy || blocked, label: 'Apply value' };
}

export function ApplySigningField(props: ApplyProps & { ui: DocumentsUi }) {
  const { ui } = props;
  const { useT } = ui;
  const t = useT();
  const { field, appearance, close, busy, error, apply } = props;
  const [date, setDate] = useState(() => field.kind === 'date' ? new Date().toLocaleDateString('sv-SE') : '');
  const [text, setText] = useState(() => date ? formatPdfSigningDate(date, field.dateFormat) : '');
  const pickDate = (value: string) => {
    setDate(value);
    setText(value ? formatPdfSigningDate(value, field.dateFormat) : '');
  };
  const [checked, setChecked] = useState(false);
  const mark = field.kind === 'signature' || field.kind === 'initials';
  const { disabled, label } = applyButton({ field, appearance, text, checked, busy });
  return <SigningDialog ui={ui} title={t('{label} · Page {page}', { label: t(pdfSigningLabels[field.kind]), page: field.page })} close={close} busy={busy}>
    <form className="jini-office-sign-form" onSubmit={(event) => {
      event.preventDefault();
      if (!disabled) apply(makeApply(field, mark ? appearance : undefined, text, checked));
    }}>
      <p>{appearance?.name ?? (field.signer || t('You'))} · {field.required ? t('Required') : t('Optional')}</p>
      <ApplyInput {...props} text={text} checked={checked} setText={setText} setChecked={setChecked} date={date} pickDate={pickDate} />
      {mark && appearance && <button type="button" className="jini-office-button" disabled={busy} onClick={props.adopt}>{t('Use a different signature')}</button>}
      {error && <p role="alert">{pdfErrorText(error, t)}</p>}
      <div className="jini-office-pdf-controls">
        <button type="button" className="jini-office-button" disabled={busy} onClick={close}>{t('Cancel')}</button>
        <button className="jini-office-button is-primary" disabled={disabled}>{t(label)}</button>
      </div>
    </form>
  </SigningDialog>;
}
