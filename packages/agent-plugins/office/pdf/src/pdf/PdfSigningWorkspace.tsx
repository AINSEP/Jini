import { PdfLink } from './PdfLink.js';
import type { DocumentsUi } from '../ports.js';
import type { Translate } from '../ports.js';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { pdfSigningLabels, type PdfSignatureAppearance, type PdfSigningField, type PdfSigningKind, type PdfSigningRect, type PdfSigningSuggestion, type PdfValue } from '@jini-ai/office/pdf';
import type { PdfBridge } from '@jini-ai/office/pdf';
import type { PdfView } from './view-state.js';
import { selectedPdfSigner, type PdfSigningChange } from '@jini-ai/office/pdf';
import { PdfSigningPage, boundsFor } from './PdfSigningPage.js';
import type { PdfViewerNavigation } from './PdfViewer.js';
import { SignatureDialog } from './SignatureDialog.js';
import { ApplySigningField, EditSigningField, fieldInput, type FieldSettingsDraft } from './SigningFieldDialogs.js';
import { SigningPalette, SigningReview } from './SigningControls.js';
import { SigningDialog } from './signing-dialog.js';
import { pdfErrorText } from './pdf-errors.js';
import { pendingForSigner, signingError, useSigningState } from './signing-state.js';

type Popup = { kind: 'edit' | 'apply'; fieldId: string } | { kind: 'adopt'; fieldId?: string | undefined } | { kind: 'finish' | 'forget' };
type ModalProps = { close: () => void; busy: boolean; error: string; confirm: () => void; includesFormEdits: boolean; includeCertificate: boolean };

function FinishSigning({ ui, close, busy, error, confirm, includesFormEdits, includeCertificate }: ModalProps & { ui: DocumentsUi }) {
  const { useT } = ui;
  const t = useT();
  return <SigningDialog ui={ui} title={t('Finish signing')} close={close} busy={busy}>
    <p>{t('A new PDF with flattened fields will be saved to your Library. The original PDF will be kept.')}</p>
    {includeCertificate && <p>{t('The signed copy will include a signing certificate page.')}</p>}
    {includesFormEdits && <p>{t('The signed copy will include your current AcroForm edits.')}</p>}
    {error && <p role="alert">{pdfErrorText(error, t)}</p>}
    <div className="jini-office-pdf-controls">
      <button type="button" className="jini-office-button" disabled={busy} onClick={close}>{t('Cancel')}</button>
      <button type="button" className="jini-office-button is-primary" disabled={busy} onClick={confirm}>{t('Save signed copy')}</button>
    </div>
  </SigningDialog>;
}

function ForgetAppearance({ ui, close, busy, error, confirm }: Omit<ModalProps, 'includesFormEdits' | 'includeCertificate'> & { ui: DocumentsUi }) {
  const { useT } = ui;
  const t = useT();
  return <SigningDialog ui={ui} title={t('Forget saved signature')} close={close} busy={busy}>
    <p>{t('Remove the reusable signature and initials from this profile?')}</p>
    {error && <p role="alert">{pdfErrorText(error, t)}</p>}
    <div className="jini-office-pdf-controls">
      <button type="button" className="jini-office-button" disabled={busy} onClick={close}>{t('Cancel')}</button>
      <button type="button" className="jini-office-button is-primary" disabled={busy} onClick={confirm}>{t('Forget signature')}</button>
    </div>
  </SigningDialog>;
}

function overlaps(suggestion: PdfSigningSuggestion, field: PdfSigningField) {
  if (field.kind !== suggestion.kind || suggestion.page !== field.page) return false;
  return field.x < suggestion.x + suggestion.width && suggestion.x < field.x + field.width
    && field.y < suggestion.y + suggestion.height && suggestion.y < field.y + field.height;
}

function useReview() {
  const [review, setReview] = useState<{ items: PdfSigningSuggestion[]; selected: Set<number> }>();
  return {
    review,
    open: (items: PdfSigningSuggestion[], hasSigner: boolean) => setReview({
      items, selected: new Set(items.flatMap(({ kind }, i) => kind !== 'date' || hasSigner ? [i] : [])),
    }),
    close: () => setReview(undefined),
    toggle: (index: number) => setReview((current) => {
      if (!current) return;
      const selected = new Set(current.selected);
      if (selected.has(index)) selected.delete(index);
      else selected.add(index);
      return { ...current, selected };
    }),
  };
}

const isSignatureField = ({ kind }: Pick<PdfSigningField, 'kind'>) => kind === 'signature' || kind === 'initials';

function usePlacement({ update, page, signer }: {
  update: ReturnType<typeof useSigningState>['update']; page: number; signer: string;
}) {
  const [placement, setPlacement] = useState<PdfSigningKind>();
  const [dragging, setDragging] = useState(false);
  const [required, setRequired] = useState(true);
  const add = async (kind: PdfSigningKind, rect: PdfSigningRect, targetPage = page) => {
    if (await update({ action: 'add', fields: [{ kind, ...rect, page: targetPage, signer: signer.trim(), required }] })) setPlacement(undefined);
  };
  const move = (field: PdfSigningField, rect: PdfSigningRect, revision: number) => update({
    action: 'edit', fieldId: field.id, field: { ...fieldInput(field), ...rect },
  }, revision);
  return { placement, setPlacement, dragging, setDragging, required, setRequired, add, move };
}

type WorkspaceProps = {
  bridge: PdfBridge; id: string; values: Readonly<Record<string, PdfValue>>; view: PdfView; form: ReactNode;
  children: (navigation: PdfViewerNavigation, tools: SigningSheetContent) => ReactNode;
};

function useSettingsDrafts() {
  const [drafts, setDrafts] = useState<ReadonlyMap<string, FieldSettingsDraft>>(new Map());
  const save = (id: string, draft: FieldSettingsDraft) => setDrafts(current => new Map(current).set(id, draft));
  const clear = (id: string) => setDrafts(current => {
    const next = new Map(current);
    next.delete(id);
    return next;
  });
  return { drafts, save, clear };
}

function useSigningWorkspace(ui: DocumentsUi, { bridge, id, values, view }: Omit<WorkspaceProps, 'children' | 'form'>) {
  const settings = useSettingsDrafts();
  const [popup, setPopup] = useState<Popup>();
  const [notice, setNotice] = useState('');
  const [removedId, setRemovedId] = useState<string>();
  const signing = useSigningState(ui, bridge, id, true);
  const draft = signing.state?.draft;
  const fields = draft?.fields ?? [];
  const signers = [...new Set(fields.map((field) => field.signer).filter(Boolean))];
  const signer = selectedPdfSigner(draft);
  const { page, guided, focusedFieldId: active } = view.state;
  const changeView = view.change;
  const setPage = (page: number) => view.change({ page });
  const placement = usePlacement({ update: signing.update, page, signer });
  const review = useReview();
  const { busy, clearError } = signing;
  const open = (dialog?: Popup) => {
    clearError();
    if (dialog?.kind === 'edit') changeView({ focusedFieldId: dialog.fieldId });
    setPopup(dialog);
  };
  const pending = pendingForSigner(fields, signer);
  const firstId = pending[0]?.id;
  useEffect(() => {
    if (guided && firstId) changeView({ focusedFieldId: firstId });
  }, [changeView, guided, firstId]);
  const next = () => {
    const field = pending[(pending.findIndex(({ id }) => id === active) + 1) % pending.length];
    if (field) changeView({ focusedFieldId: field.id });
  };
  const canFinish = fields.every((field) => !field.required || field.value) && fields.some(({ value }) => value?.kind === 'mark');
  const setSigner = (name: string) => signing.update({ action: 'signer', signer: name.trim() || null });
  return {
    page, setPage, signer, signers, setSigner, guided, popup, open, settings, notice, setNotice, active,
    id, signing, draft, fields, placement, review, busy, next, canFinish, pending, view,
    removedId,
    remove: async (fieldId: string) => {
      if (!await signing.update({ action: 'remove', fieldId })) return false;
      open();
      setRemovedId(fieldId);
      return true;
    },
    undoRemove: async () => {
      if (removedId && await signing.restore(removedId)) setRemovedId(undefined);
    },
    finish: async () => {
      if (!await signing.finish(values, Boolean(view.state.includeCertificate))) return;
      open();
      view.change({ guided: false, panel: 'sign', focusedFieldId: null });
      review.close();
    },
  };
}

type Workspace = ReturnType<typeof useSigningWorkspace>;

function useAppearances({ signer, signing, setSigner }: Workspace) {
  const [temporary, setTemporary] = useState<Record<string, PdfSignatureAppearance>>({});
  const saved = signing.state?.saved ?? undefined;
  const get = (name: string) => {
    if (Object.hasOwn(temporary, name)) return temporary[name];
    return !name || saved?.name === name ? saved : undefined;
  };
  const adopt = async (appearance: PdfSignatureAppearance, remember: boolean, assigned?: string) => {
    if (assigned && assigned !== appearance.name) return false;
    if (remember && !await signing.adopt(appearance)) return false;
    if (!assigned && appearance.name !== signer && !await setSigner(appearance.name)) return false;
    setTemporary((current) => ({ ...current, [appearance.name]: appearance }));
    return true;
  };
  const forget = async () => {
    if (!await signing.adopt(null)) return false;
    if (saved) setTemporary((current) => Object.fromEntries(Object.entries(current).filter(([name]) => name !== saved.name)));
    return true;
  };
  return { get, adopt, forget, saved };
}

function openField(workspace: Workspace, field: PdfSigningField) {
  workspace.view.change({ focusedFieldId: field.id });
  workspace.open({ kind: field.value ? 'edit' : 'apply', fieldId: field.id });
}

function selectedField({ popup, active }: Pick<Workspace, 'popup' | 'active'>) {
  return popup && 'fieldId' in popup ? popup.fieldId : active;
}

function previewPage(ui: DocumentsUi, workspace: Workspace, t: Translate): PdfViewerNavigation {
  const { draft, fields, signer, guided, busy, placement, active, review, view } = workspace;
  const { IconButton } = ui;
  const signOpen = view.state.panelOpen && view.state.panel === 'sign';
  const canPlace = Boolean(draft && !draft.signedCopy && !guided && !busy);
  return {
    revision: draft?.revision,
    signingFocus: fields.find(({ id }) => id === active),
    signingTools: draft && <>
      <IconButton icon="quill-pen-line" className="jini-office-button jini-office-sign-trigger" label={t(signOpen ? 'Hide signing tools' : 'Show signing tools')}
        aria-expanded={signOpen} onClick={() => view.change({ panel: 'sign', panelOpen: !signOpen })}>{t('Sign')}</IconButton>
      {placement.placement && <p className="jini-office-sign-place-help" role="status">{t('Click the page to place the field.')}</p>}
    </>,
    overlay: (number) => draft && !draft.signedCopy && <PdfSigningPage ui={ui} page={number} target={{ id: workspace.id, revision: draft.revision }}
      fields={fields.filter(({ page }) => page === number)} appearances={draft.appearances}
      suggestions={review.review?.items.filter(({ page }, i) => page === number && review.review!.selected.has(i)) ?? []}
      active={active ?? undefined} selected={selectedField(workspace) ?? undefined} busy={busy} canPlace={canPlace} dragging={placement.dragging} signer={signer} placement={placement.placement}
      add={(kind, rect) => void placement.add(kind, rect, number)} open={(field) => openField(workspace, field)}
      edit={(field) => workspace.open({ kind: 'edit', fieldId: field.id })}
      remove={(field) => void workspace.remove(field.id)} update={placement.move} />,
  };
}

type DialogProps = { workspace: Workspace; appearances: ReturnType<typeof useAppearances>; includesFormEdits: boolean };

function dialogBase(workspace: Workspace) {
  return { error: workspace.signing.error, busy: workspace.busy, close: () => workspace.open() };
}

function AdoptAppearance({ ui, workspace, appearances, field }: Omit<DialogProps, 'includesFormEdits'> & { field?: PdfSigningField | undefined } & { ui: DocumentsUi }) {
  const { useT } = ui;
  const t = useT();
  const { open, signer, setNotice } = workspace;
  const [error, setError] = useState('');
  const name = field?.signer || signer.trim();
  const base = dialogBase(workspace);
  const save = async (appearance: PdfSignatureAppearance, remember: boolean) => {
    if (field?.signer && appearance.name.normalize('NFC') !== field.signer.normalize('NFC')) {
      setError(t('Enter the assigned signer’s name, {signer}.', { signer: field.signer }));
      return;
    }
    if (field) {
      if (!await workspace.signing.update({ action: 'apply', fieldId: field.id, appearance })) return;
      open();
      if (remember && !await workspace.signing.adopt(appearance)) return;
      setNotice('Signature applied.');
    } else if (await appearances.adopt(appearance, remember)) {
      open();
      setNotice('Signature and initials adopted.');
    }
  };
  return <SignatureDialog ui={ui} {...base} close={base.close} error={base.error || error} signer={name} current={appearances.get(name)}
    fieldKind={field?.kind} save={(appearance, remember) => void save(appearance, remember)} />;
}

const needsAppearance = (field: PdfSigningField, appearance?: PdfSignatureAppearance) => isSignatureField(field) && !appearance;

function WorkspaceDialogs({ ui, workspace, appearances, includesFormEdits }: DialogProps & { ui: DocumentsUi }) {
  const { useT } = ui;
  const t = useT();
  const { popup, open, fields, signing, finish } = workspace;
  if (!popup || popup.kind === 'edit') return null;
  const base = dialogBase(workspace);
  if (popup.kind === 'finish') return <FinishSigning ui={ui} {...base} includesFormEdits={includesFormEdits} includeCertificate={Boolean(workspace.view.state.includeCertificate)} confirm={() => void finish()} />;
  if (popup.kind === 'forget') return <ForgetAppearance ui={ui} {...base} confirm={() => {
    void appearances.forget().then((done) => { if (done) open(); });
  }} />;
  const fieldId = 'fieldId' in popup ? popup.fieldId : undefined;
  const field = fields.find(({ id }) => id === fieldId);
  if (popup.kind === 'adopt') return <AdoptAppearance ui={ui} workspace={workspace} appearances={appearances} field={field} />;
  if (!field) return <SigningDialog ui={ui} title={t('Signing field')} {...base} close={base.close}><p>{t('This field is no longer available.')}</p><button onClick={base.close}>{t('Close')}</button></SigningDialog>;
  const change = async (change: PdfSigningChange) => {
    const draft = await signing.update(change);
    if (!draft) return;
    open();
  };
  const appearance = appearances.get(field.signer);
  if (popup.kind === 'apply' && needsAppearance(field, appearance)) return <AdoptAppearance ui={ui} workspace={workspace} appearances={appearances} field={field} />;
  return <ApplySigningField key={field.id} ui={ui} {...base} field={field} appearance={appearance}
      apply={(edit) => void change(edit)} adopt={() => open({ kind: 'adopt', fieldId: field.id })} />;
}

function SigningSettings({ ui, workspace, field }: { ui: DocumentsUi; workspace: Workspace; field: PdfSigningField }) {
  const { settings, signing, open } = workspace;
  const close = () => { settings.clear(field.id); open(); };
  const change = async (edit: PdfSigningChange) => {
    // Removing goes the same way as from the page, so it can be undone.
    if (edit.action === 'remove') {
      if (await workspace.remove(edit.fieldId)) settings.clear(field.id);
      return;
    }
    if (await signing.update(edit)) close();
  };
  const draft = settings.drafts.get(field.id) ?? fieldInput(field);
  return <EditSigningField key={field.id} ui={ui} busy={signing.busy} error={signing.error} field={field} close={close}
    draft={draft} update={value => settings.save(field.id, value)} change={edit => void change(edit)} />;
}

function ProposalReview({ ui, workspace }: { workspace: Workspace } & { ui: DocumentsUi }) {
  const { review, signing, busy, signer, placement, setPage } = workspace;
  const items = review.review;
  if (!items) return null;
  const selected = new Set([...items.selected].filter((i) => items.items[i]?.kind !== 'date' || signer.trim()));
  const accept = async () => {
    const fields = items.items.filter((_, i) => selected.has(i)).map(({ page, x, y, width, height, kind, label, source }) => ({
      page, x, y, width, height, kind, label: source === 'text' ? label : undefined, signer: signer.trim(), required: placement.required,
    }));
    if (await signing.update({ action: 'add', fields })) review.close();
  };
  return <SigningReview ui={ui} suggestions={items.items} selected={selected} toggle={review.toggle} busy={busy}
    canAddDate={Boolean(signer.trim())} accept={() => void accept()} close={review.close} go={setPage} />;
}

function FieldsPanel({ ui, workspace, form }: { workspace: Workspace; form: ReactNode } & { ui: DocumentsUi }) {
  const { useT, pageEntity, Glyph, IconButton } = ui;
  const t = useT();
  const { fields, signer, guided, page, busy, placement, signing, review, setNotice, setPage, draft, id } = workspace;
  const detect = async () => {
    const suggestions = await signing.detect();
    if (!suggestions) return;
    const fresh = suggestions.filter((candidate) => !fields.some((field) => overlaps(candidate, field)));
    setNotice(fresh.length ? '' : 'No new signing fields were detected.');
    if (fresh.length) review.open(fresh, Boolean(signer.trim()));
    else review.close();
  };
  const pageFields = fields.filter((field) => field.page === page);
  return <>
    {form}
    {!guided && <>
      <SigningPalette ui={ui} signer={signer} disabled={busy} required={placement.required} setRequired={placement.setRequired}
        placement={placement.placement} select={placement.setPlacement} setDragging={placement.setDragging} detect={() => void detect()} detectingDisabled={busy} firstField={!fields.length}
        place={() => { if (placement.placement) void placement.add(placement.placement, boundsFor(placement.placement, 0.38, 0.46)); }} />
      <ProposalReview ui={ui} workspace={workspace} />
    </>}
    {pageFields.length > 0 && <ul className="jini-office-sign-field-list" aria-label={t('Fields on this page')}>
      {pageFields.map((field) => <li key={field.id} {...(draft && pageEntity({ kind: 'pdf-field', id: field.id, parentId: id,
        page: field.page, revision: draft.revision }, field.id === selectedField(workspace)))}>
        <button type="button" className="jini-office-sign-field-link" disabled={busy} onClick={() => {
          setPage(field.page);
          openField(workspace, field);
        }}>
          <span><strong>{t(pdfSigningLabels[field.kind])}</strong><small>{field.signer || t('You')}</small></span>
          <Glyph name={field.value ? 'checkbox-circle-line' : 'arrow-right-s-line'} size={16} />
        </button>
        {!field.value && <IconButton label={t('Field settings')} icon="settings-3-line" disabled={busy}
          onClick={() => workspace.open({ kind: 'edit', fieldId: field.id })} />}
      </li>)}
    </ul>}
  </>;
}

function SignersPanel({ ui, workspace }: { workspace: Workspace } & { ui: DocumentsUi }) {
  const { useT } = ui;
  const t = useT();
  const { busy, signer, signers, setSigner } = workspace;
  const [name, setName] = useState(signer);
  return <>
    <form className="jini-office-sign-signer" onSubmit={(event) => { event.preventDefault(); void setSigner(name); }}>
      <label>{t('Signer')}<input value={name} onChange={(event) => setName(event.currentTarget.value)}
        maxLength={120} disabled={busy} placeholder={t('Signer’s full name')} /></label>
      <button type="submit" className="jini-office-button" disabled={busy || name.trim() === signer}>{t('Set signer')}</button>
    </form>
    {signers.length > 0 && <label className="jini-office-sign-signer">{t('Assigned signers')}
      <select value={signers.includes(signer) ? signer : ''} disabled={busy} onChange={(event) => void setSigner(event.currentTarget.value)}>
        <option value="" disabled>{t('Choose…')}</option>{signers.map((name) => <option key={name}>{name}</option>)}
      </select>
    </label>}
  </>;
}

function SignPanel({ ui, workspace, hasSaved }: { workspace: Workspace; hasSaved: boolean } & { ui: DocumentsUi }) {
  const { useT, IconButton, Glyph } = ui;
  const t = useT();
  const { busy, guided, pending, next, open, signer, view } = workspace;
  return <>
    <div className="jini-office-sign-row">
      {signer && <p className="jini-office-sign-badge">{t('Signing as {signer}', { signer })}</p>}
      <IconButton label={t('Adopt signature')} icon="quill-pen-line" disabled={busy} onClick={() => open({ kind: 'adopt' })} />
      {hasSaved && <IconButton label={t('Forget saved signature')} icon="delete-bin-line" disabled={busy} onClick={() => open({ kind: 'forget' })} />}
    </div>
    <label className="jini-office-sign-check"><input type="checkbox" checked={Boolean(view.state.includeCertificate)}
      disabled={busy} onChange={(event) => view.change({ includeCertificate: event.currentTarget.checked })} /> {t('Add signing certificate page')}</label>
    {guided && <div className="jini-office-sign-row">
      {pending.length > 0
        ? <button type="button" className="jini-office-button" disabled={busy} onClick={next}>
          <Glyph name="arrow-right-line" size={16} />{t('Next signing field')}
        </button>
        : <p className="jini-office-sign-hint">{t('No pending fields for this signer.')}</p>}
      <IconButton label={t('Exit signing')} icon="logout-box-r-line" disabled={busy} onClick={() => view.change({ guided: false, panel: 'fields', focusedFieldId: null })} />
    </div>}
  </>;
}

function PanelContent({ ui, workspace, appearances, form }: Omit<DialogProps, 'includesFormEdits'> & { form: ReactNode } & { ui: DocumentsUi }) {
  const { useT, Glyph, IconButton } = ui;
  const t = useT();
  const { draft, signing, busy } = workspace;
  const panel = workspace.view.state.panel;
  if (!draft) return <>{panel === 'fields' && form}{!signing.error && <p role="status">{t('Loading signing draft…')}</p>}</>;
  if (draft.signedCopy && panel === 'fields') return form;
  if (draft.signedCopy) {
    const copy = draft.signedCopy;
    return <>
      <p className="jini-office-sign-hint" role="status">{t('Signed copy saved to Library as {name}.', { name: copy.name })}</p>
      <div className="jini-office-sign-row">
        <PdfLink className="jini-office-button is-primary" id={copy.id} ui={ui}><Glyph name="file-pdf-2-line" size={16} />{t('Open the signed copy')}</PdfLink>
        <IconButton label={t('Download signed copy')} icon="download-2-line" disabled={busy} onClick={() => {
          void signing.download(copy.id).then((saved) => { if (saved) workspace.setNotice('Signed PDF exported.'); });
        }} />
      </div>
    </>;
  }
  switch (panel) {
    case 'fields': return <FieldsPanel ui={ui} workspace={workspace} form={form} />;
    case 'signers': return <SignersPanel ui={ui} key={workspace.signer} workspace={workspace} />;
    case 'sign': return <SignPanel ui={ui} workspace={workspace} hasSaved={Boolean(appearances.saved)} />;
    default: return null;
  }
}

type SigningSheetContent = { summary?: ReactNode | undefined; content: ReactNode };

function SigningSummary({ ui, workspace }: { ui: DocumentsUi; workspace: Workspace }) {
  const { t, number } = ui.useFormats();
  const { fields, pending, busy, canFinish, open, removedId } = workspace;
  const undo = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // The removed field took the focused control with it.
    const button = undo.current;
    if (button && button.ownerDocument.activeElement === button.ownerDocument.body) button.focus();
  }, [removedId]);
  return <>
    <button className="jini-office-button" type="button" disabled={busy || !pending.length} onClick={workspace.next}>{t('Next field')}</button>
    {removedId && <button ref={undo} className="jini-office-button" type="button" disabled={busy} onClick={() => void workspace.undoRemove()}>{t('Undo field removal')}</button>}
    <span className="jini-office-sign-badge" role="status">{t('{complete} of {total} done', {
      complete: number(fields.filter(({ value }) => value).length), total: number(fields.length),
    })}</span>
    <button className="jini-office-button is-primary" type="button" data-finish={canFinish} disabled={busy || !canFinish}
      onClick={() => open({ kind: 'finish' })}>{t('Finish')}</button>
  </>;
}

function SigningPanelContent({ ui, workspace, appearances, form }: Omit<DialogProps, 'includesFormEdits'> & { form: ReactNode } & { ui: DocumentsUi }) {
  const t = ui.useT();
  const { signing, notice, popup, draft, guided, pending, busy, review, placement, view } = workspace;
  const start = () => { review.close(); placement.setPlacement(undefined); workspace.setNotice(''); view.start(); };
  return <div className="jini-office-sign-panel-content">
    <PanelContent ui={ui} workspace={workspace} appearances={appearances} form={form} />
    {draft && !draft.signedCopy && !guided && pending.length > 0 && view.state.panel === 'sign' &&
      <button type="button" className="jini-office-button" onClick={start} disabled={busy}>{t('Start signing')}</button>}
    {!popup && signing.error && <p className="jini-office-sign-message" role="alert">{pdfErrorText(signing.error, t)}</p>}
    {notice && <p className="jini-office-sign-message" role="status">{t(notice)}</p>}
  </div>;
}

function CreateRequestedSignature({ ui, id, request }: { ui: DocumentsUi; id: string; request: NonNullable<PdfView['state']['signatureRequest']> }) {
  const { invoke, useT } = ui;
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const respond = async (appearance: PdfSignatureAppearance | null) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try { await invoke('pdf.signingRespond', { id, requestId: request.requestId, appearance }); }
    catch (error) { setError(signingError(error)); }
    finally { setBusy(false); }
  };
  return <SignatureDialog ui={ui} signer="" save={(appearance) => void respond(appearance)} close={() => void respond(null)}
    busy={busy} error={error} createOnce hint={request.signers.length ? t('Enter the name used for your signing field: {signer}', { signer: request.signers.join(', ') }) : undefined} />;
}

function signingSummary(ui: DocumentsUi, workspace: Workspace) {
  return (workspace.fields.length > 0 || workspace.removedId) && !workspace.draft?.signedCopy ? <SigningSummary ui={ui} workspace={workspace} /> : undefined;
}

function showSigningError({ view: { state: { panelOpen, panel } }, popup, signing }: Workspace) {
  return (!panelOpen || !['fields', 'signers', 'sign'].includes(panel)) && !popup && Boolean(signing.error);
}

function activeSettings({ popup, fields }: Workspace) {
  const id = popup?.kind === 'edit' ? popup.fieldId : undefined;
  return fields.find(field => field.id === id);
}

export function PdfSigningWorkspace({ ui, useSigningWorkspaceHook = useSigningWorkspace, useAppearancesHook = useAppearances, children, form, ...props }: WorkspaceProps & { ui: DocumentsUi; useSigningWorkspaceHook?: typeof useSigningWorkspace | undefined; useAppearancesHook?: typeof useAppearances | undefined }) {
  const { useT } = ui;
  const t = useT();
  const workspace = useSigningWorkspaceHook(ui, props);
  const appearances = useAppearancesHook(workspace);
  const { panelOpen, signatureRequest } = workspace.view.state;
  const { setPlacement, setDragging } = workspace.placement;
  const placing = panelOpen && workspace.view.state.panel === 'fields';
  useEffect(() => { if (!placing) { setPlacement(undefined); setDragging(false); } }, [placing, setPlacement, setDragging]);
  const summary = signingSummary(ui, workspace);
  const showError = showSigningError(workspace);
  const field = activeSettings(workspace);
  return <div className="jini-office-sign-workspace" data-settings={Boolean(field) || undefined}>
    <div>{children(previewPage(ui, workspace, t), {
      summary, content: <SigningPanelContent ui={ui} workspace={workspace} appearances={appearances} form={form} />,
    })}</div>
    {field && <SigningSettings ui={ui} workspace={workspace} field={field} />}
    {signatureRequest ? <CreateRequestedSignature ui={ui} id={props.id} key={signatureRequest.requestId} request={signatureRequest} />
      : workspace.popup && <WorkspaceDialogs ui={ui} key={workspace.popup.kind} workspace={workspace} appearances={appearances}
        includesFormEdits={Object.keys(props.values).length > 0} />}
    {showError && <p className="jini-office-sign-message" role="alert">{pdfErrorText(workspace.signing.error, t)}</p>}
  </div>;
}
