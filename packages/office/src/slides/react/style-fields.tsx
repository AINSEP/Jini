import { useState } from 'react';
import { designFonts, styleGuide, type StyleGuide } from '../../slides.js';
import type { Translate } from './ports.js';
import { slideError } from './live-decks.js';

/** Runs one save at a time and keeps its error message for the dialog. */
export function useSave(onClose: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (work: () => Promise<unknown>, fallback: string) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try { await work(); onClose(); } catch (problem) { setError(slideError(problem, fallback)); } finally { setBusy(false); }
  };
  return { busy, error, setError, run };
}

export function DialogActions({ t, busy, label, onClose, disabled }: { t: Translate; busy: boolean; label: string; onClose: () => void; disabled?: boolean }) {
  return <div className="jini-office-slide-actions">
    <button type="submit" className="jini-office-button is-primary" disabled={busy || disabled}>{label}</button>
    <button type="button" className="jini-office-button" disabled={busy} onClick={onClose}>{t('Cancel')}</button>
  </div>;
}

const colorLabels: Record<keyof StyleGuide['colors'], string> = {
  primary: 'Primary', accent: 'Accent', background: 'Background', surface: 'Surface', ink: 'Text', muted: 'Muted text', border: 'Borders',
};

export function ColorFields({ t, value, onChange }: { t: Translate; value: StyleGuide['colors']; onChange: (colors: StyleGuide['colors']) => void }) {
  return <fieldset className="jini-office-slide-colors"><legend>{t('Colors')}</legend>
    {(Object.keys(colorLabels) as (keyof StyleGuide['colors'])[]).map((key) =>
      <label key={key}><input type="color" value={value[key]} onChange={(event) => onChange({ ...value, [key]: event.currentTarget.value })} />{t(colorLabels[key])}</label>)}
  </fieldset>;
}

function FontField({ label, value, onChange }: { label: string; value: StyleGuide['fonts']['body']; onChange: (font: StyleGuide['fonts']['body']) => void }) {
  return <label>{label}<select value={value} onChange={(event) => onChange(styleGuide.shape.fonts.shape.body.parse(event.currentTarget.value))}>
    {designFonts.map((font) => <option key={font} value={font}>{font}</option>)}
  </select></label>;
}

export function ShapeFields({ t, draft, update }: { t: Translate; draft: StyleGuide; update: (patch: Partial<StyleGuide>) => void }) {
  return <div className="jini-office-slide-style-row">
    <FontField label={t('Heading font')} value={draft.fonts.display} onChange={(display) => update({ fonts: { ...draft.fonts, display } })} />
    <FontField label={t('Body font')} value={draft.fonts.body} onChange={(body) => update({ fonts: { ...draft.fonts, body } })} />
    <label>{t('Corner radius')}<input type="number" min={0} max={40} value={draft.radius} onChange={(event) => update({ radius: Number(event.currentTarget.value) })} /></label>
    <label>{t('Spacing unit')}<input type="number" min={3} max={8} value={draft.spacing} onChange={(event) => update({ spacing: Number(event.currentTarget.value) })} /></label>
  </div>;
}
