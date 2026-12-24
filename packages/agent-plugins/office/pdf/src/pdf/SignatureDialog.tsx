import type { DocumentsUi } from '../ports.js';
import { useState, type CSSProperties } from 'react';
import { pdfSignatureFonts, type PdfSignatureAppearance, type PdfSignatureFont, type PdfSignatureImage, type PdfSigningKind } from '@jini-ai/office/pdf';
import { pdfErrorText } from './pdf-errors.js';
import { SigningDialog } from './signing-dialog.js';
import { typedInitialsImage, pngUrl, SigningPad, SigningUpload } from './signing-images.js';

const methodLabels = { type: 'Type', draw: 'Draw', upload: 'Upload' } as const;
const methods = ['type', 'draw', 'upload'] as const;
type Method = typeof methods[number];

export function SignaturePreview({ ui, appearance, initials }: { appearance: PdfSignatureAppearance; initials: boolean } & { ui: DocumentsUi }) {
  const { useT } = ui;
  const t = useT();
  if (appearance.kind === 'type') {
    const text = initials ? appearance.initials : appearance.name;
    const style = { '--jini-office-pdf-signature-length': Math.max(1, Array.from(text).length) } as CSSProperties;
    return <span className="jini-office-sign-script" data-signature-font={appearance.font} style={style}>{text}</span>;
  }
  return <img className="jini-office-sign-preview" src={pngUrl(initials ? appearance.initials : appearance.signature)} alt={initials ? t('Adopted initials') : t('Adopted signature')} />;
}

type Images = { signature?: PdfSignatureImage | undefined; initials?: PdfSignatureImage | undefined };

function SignatureImages({ ui, method, images, change, pending, fieldKind }: {
  method: 'draw' | 'upload'; images: Images; change: (key: keyof Images, value?: PdfSignatureImage) => void;
  pending: (key: keyof Images, value: boolean) => void; fieldKind?: PdfSigningKind | undefined;
} & { ui: DocumentsUi }) {
  const { useT } = ui;
  const t = useT();
  const keys = fieldKind === 'signature' ? ['signature'] as const : ['signature', 'initials'] as const;
  return <div className="jini-office-sign-images">
    {keys.map((key) => {
      const label = key === 'signature' ? t('Signature') : t('Initials');
      return method === 'draw'
        ? <SigningPad ui={ui} key={key} label={label} saved={images[key]} change={(value) => change(key, value)} />
        : <SigningUpload ui={ui} key={key} label={label} image={images[key]} change={(value) => change(key, value)}
          pending={(value) => pending(key, value)} />;
    })}
  </div>;
}

function defaultInitials(name: string) {
  return name.trim().split(/\s+/u).map((word) => Array.from(word)[0]).join('').slice(0, 20);
}

function TypeSignature({ ui, name, initials, setInitials, font, setFont }: {
  name: string; initials: string; setInitials: (value: string) => void; font: PdfSignatureFont; setFont: (value: PdfSignatureFont) => void;
} & { ui: DocumentsUi }) {
  const { useT } = ui;
  const t = useT();
  return <>
    <label>{t('Initials')} <input required maxLength={20} value={initials} onChange={(event) => setInitials(event.currentTarget.value)} /></label>
    <fieldset className="jini-office-sign-fonts">
      <legend>{t('Signature style')}</legend>
      {pdfSignatureFonts.map((option) => <label key={option}>
        <input type="radio" name="signature-style" value={option} checked={font === option} onChange={() => setFont(option)} />
        <span>{option}</span>
        <SignaturePreview ui={ui} appearance={{ kind: 'type', font: option, name: name || 'Your signature', initials }} initials={false} />
        <SignaturePreview ui={ui} appearance={{ kind: 'type', font: option, name, initials }} initials />
      </label>)}
    </fieldset>
  </>;
}

function useSignatureImages(current?: PdfSignatureAppearance) {
  const [images, setImages] = useState<Images>(current && current.kind !== 'type' ? current : {});
  const [loading, setLoading] = useState<Partial<Record<keyof Images, boolean>>>({});
  return {
    images, loading: Object.values(loading).some(Boolean),
    reset: () => setImages({}),
    changeImage: (key: keyof Images, value?: PdfSignatureImage) => setImages((old) => ({ ...old, [key]: value })),
    pending: (key: keyof Images, value: boolean) => setLoading((old) => ({ ...old, [key]: value })),
  };
}

function selectedAppearance(ui: DocumentsUi, { name, method, font, initials, images, fieldKind }: {
  name: string; method: Method; font: PdfSignatureFont; initials: string; images: Images; fieldKind?: PdfSigningKind | undefined;
}): PdfSignatureAppearance | undefined {
  if (method === 'type') return { name: name.trim(), kind: 'type', initials: initials.trim(), font };
  if (images.signature && (images.initials || (fieldKind === 'signature' && initials))) {
    return { name: name.trim(), kind: method, signature: images.signature, initials: images.initials ?? typedInitialsImage(ui, initials) };
  }
}

function useTypedAppearance(name: string, current?: PdfSignatureAppearance) {
  const existing = current?.kind === 'type' ? current : undefined;
  const [initials, setInitials] = useState<string>();
  const [font, setFont] = useState<PdfSignatureFont>(existing?.font ?? pdfSignatureFonts[0]);
  const typedInitials = initials ?? (existing?.name === name ? existing.initials : defaultInitials(name));
  return { typedInitials, setInitials, font, setFont };
}

function useAdoption(ui: DocumentsUi, signer: string, current?: PdfSignatureAppearance, fieldKind?: PdfSigningKind) {
  const [name, setName] = useState(current?.name ?? signer);
  const [method, setMethod] = useState<Method>(current?.kind ?? 'type');
  const drawing = useSignatureImages(current);
  const typed = useTypedAppearance(name, current);
  const appearance = selectedAppearance(ui, { name, method, font: typed.font, initials: typed.typedInitials, images: drawing.images, fieldKind });
  return {
    ...drawing, ...typed, name, setName, method, appearance,
    select: (next: Method) => { if (next !== method) { setMethod(next); drawing.reset(); } },
  };
}

function canApplyAppearance(appearance?: PdfSignatureAppearance): appearance is PdfSignatureAppearance {
  return Boolean(appearance?.name && (appearance.kind !== 'type' || appearance.initials));
}

function signatureTitle(createOnce?: boolean, fieldKind?: PdfSigningKind) {
  return createOnce ? 'Create your signature once' : fieldKind === 'signature' ? 'Create signature' : 'Adopt signature and initials';
}

function signatureAction(createOnce?: boolean, fieldKind?: PdfSigningKind) {
  if (createOnce) return 'Save signature and continue';
  if (fieldKind === 'signature') return 'Apply signature';
  if (fieldKind === 'initials') return 'Apply initials';
  return 'Adopt';
}

export function SignatureDialog({ ui, useAdoptionHook = useAdoption, signer, current, save, close, busy, error, fieldKind, createOnce, hint }: {
  signer: string; current?: PdfSignatureAppearance | undefined; save: (appearance: PdfSignatureAppearance, remember: boolean) => void;
  close: () => void; busy: boolean; error: string; fieldKind?: PdfSigningKind | undefined; createOnce?: boolean | undefined; hint?: string | undefined;
} & { ui: DocumentsUi; useAdoptionHook?: typeof useAdoption | undefined }) {
  const { useT } = ui;
  const t = useT();
  const adoption = useAdoptionHook(ui, signer, current, fieldKind);
  const [remember, setRemember] = useState(true);
  const { appearance, name, method, loading } = adoption;
  const enabled = canApplyAppearance(appearance) && !busy && !loading;
  return <SigningDialog ui={ui} title={t(signatureTitle(createOnce, fieldKind))} close={close} busy={busy}>
    <form className="jini-office-sign-form" onSubmit={(event) => {
      event.preventDefault();
      if (enabled) save(appearance, createOnce || remember);
    }}>
      {hint && <p>{hint}</p>}
      <label>{t('Full name')} <input required maxLength={120} value={name} disabled={busy}
        onChange={(event) => adoption.setName(event.currentTarget.value)} /></label>
      <div className="jini-office-pdf-controls" aria-label={t('Signature method')}>
        {methods.filter((option) => !createOnce || option !== 'upload').map((option) => <button key={option} type="button" className="jini-office-button" aria-pressed={method === option}
          disabled={busy || loading} onClick={() => adoption.select(option)}>{t(methodLabels[option])}</button>)}
      </div>
      {method === 'type'
        ? <TypeSignature ui={ui} name={name} initials={adoption.typedInitials} setInitials={adoption.setInitials} font={adoption.font} setFont={adoption.setFont} />
        : <SignatureImages ui={ui} key={method} method={method} images={adoption.images} change={adoption.changeImage} pending={adoption.pending} fieldKind={fieldKind} />}
      {!createOnce && <label className="jini-office-sign-check"><input type="checkbox" checked={remember} onChange={(event) => setRemember(event.currentTarget.checked)} />
        {t('Save signature for reuse')}</label>}
      {error && <p role="alert">{pdfErrorText(error, t)}</p>}
      <div className="jini-office-pdf-controls">
        <button type="button" className="jini-office-button" disabled={busy} onClick={close}>{t('Cancel')}</button>
        <button className="jini-office-button is-primary" disabled={!enabled}>{t(signatureAction(createOnce, fieldKind))}</button>
      </div>
    </form>
  </SigningDialog>;
}
