import { describePdfError, pdfErrorText } from './pdf-errors.js';
import { PdfLink } from './PdfLink.js';
import type { DocumentsUi } from '../ports.js';
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import type { PdfInspection, PdfResult, PdfValue } from '@jini-ai/office/pdf';
import { fileDetailsTabs, pdfSigningPanels, pdfViewerTabs, type FileDetailsTab, type PdfBridge, type PdfViewState,
  type PdfViewerTab, type ViewerFileSheet } from '@jini-ai/office/pdf';
import { formWidgets, PdfFields, PdfFormPage } from './PdfFields.js';
import { PdfSigningWorkspace } from './PdfSigningWorkspace.js';
import { PdfViewer } from './PdfViewer.js';
import { usePdfView, type PdfView } from './view-state.js';

type PdfSource = Awaited<ReturnType<PdfBridge['read']>>;

function usePdfFile({ bridge, id }: { bridge: PdfBridge; id: string }) {
  const [file, setFile] = useState<PdfSource>();
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    void bridge.read({ id }).then((result) => { if (active) setFile(result); })
      .catch((error: unknown) => { if (active) setError(describePdfError(error, 'The PDF operation failed.')); });
    return () => { active = false; };
  }, [bridge, id]);
  return { file, error };
}

function pdfNotice({ inspection }: { inspection: PdfResult<PdfInspection> }) {
  if (inspection.kind !== 'ok') return inspection.message;
  const { encrypted, xfa, signed, acroFormFallback } = inspection.value;
  if (encrypted) return 'This PDF is encrypted.';
  if (xfa && !acroFormFallback) return 'This document uses XFA forms.';
  if (acroFormFallback && !signed) return 'Draft copies use this PDF’s AcroForm fields.';
  if (signed) return 'This copy is read-only because the PDF has a digital signature.';
  return '';
}

function useFormEdits({ bridge, id, invoke, guardClose }: { bridge: PdfBridge; id: string; guardClose: DocumentsUi['guardClose']; invoke: DocumentsUi['invoke'] }) {
  const [values, setValues] = useState<Readonly<Record<string, PdfValue>>>({});
  const current = useRef(values);
  const saved = useRef(values);
  const pending = useRef<Promise<void> | undefined>(undefined);
  const [preview, setPreview] = useState<Uint8Array>();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [savedId, setSavedId] = useState<string>();
  const change = ({ name, value }: { name: string; value: PdfValue }) => {
    current.current = { ...current.current, [name]: value };
    setValues(current.current);
    setStatus('');
    setSavedId(undefined);
  };
  const perform = async ({ action }: { action: 'preview' | 'save' }) => {
    setBusy(true);
    setStatus('');
    try {
      if (action === 'preview') {
        const result = await bridge.preview({ id, values });
        if (result.kind === 'ok') { setPreview(result.value); setStatus('Preview updated.'); }
        else setStatus(result.message);
      } else {
        const snapshot = current.current;
        const result = await invoke('pdf.fill', { fileId: id, values: snapshot });
        if (snapshot !== current.current) return;
        if (result.kind !== 'ok') setStatus(result.message);
        else if (result.value.drafts[0]) {
          saved.current = snapshot;
          setSavedId(result.value.drafts[0].id);
          setStatus('PDF draft saved. The original was kept.');
        }
      }
    } catch (error) { setStatus(describePdfError(error, 'The PDF operation failed.')); }
    finally { setBusy(false); }
  };
  const save = () => pending.current ??= perform({ action: 'save' }).finally(() => { pending.current = undefined; });
  const run = (input: { action: 'preview' | 'save' }) => input.action === 'save' ? save() : perform(input);
  useEffect(() => guardClose?.({
    unsaved: () => current.current !== saved.current,
    version: () => current.current,
    save,
  }), [guardClose, id, invoke]);
  return { values, preview, busy, status, savedId, change, run };
}

type Edits = ReturnType<typeof useFormEdits>;
type Viewer = ReturnType<DocumentsUi['bindPdfViewer']>;

function canEditPdf(info: PdfInspection, electronicSigned?: boolean) {
  return !electronicSigned && !info.encrypted && !info.signed && (!info.xfa || info.acroFormFallback);
}

type Sheet = { fileSheet?: ViewerFileSheet<ReactNode> | undefined; title?: string | undefined };
type ClosableSheet = Sheet & { onClose: () => void };
type DocumentProps = ClosableSheet & { file: PdfSource; edits: Edits; viewer: Viewer; bridge: PdfBridge; id: string; view: PdfView };

const tabLabels: Record<PdfViewerTab, string> = {
  fields: 'Fields', signers: 'Signers', sign: 'Sign', details: 'Details', tags: 'Labels', actions: 'Actions',
};
const isFileTab = (tab: PdfViewerTab): tab is FileDetailsTab => fileDetailsTabs.some((id) => id === tab);

type SheetTools = { summary?: ReactNode | undefined; content: ReactNode };
type PdfSheetProps = ClosableSheet & {
  ui: DocumentsUi; view: PdfView; children: ReactNode; signing?: boolean | undefined; form?: ReactNode | undefined; tools?: SheetTools | undefined;
};

function pdfSheetTabs({ ui, fileSheet, signing, form }: Pick<PdfSheetProps, 'ui' | 'fileSheet' | 'signing' | 'form'>): readonly PdfViewerTab[] {
  if (fileSheet) return ui.signingAvailable === false ? ['fields', ...fileDetailsTabs] : pdfViewerTabs;
  if (signing) return pdfSigningPanels;
  return form ? ['fields'] : [];
}

function pdfSheetTab({ active, t, fileSheet, tools, form }: Pick<PdfSheetProps, 'fileSheet' | 'tools' | 'form'> & {
  active: PdfViewerTab; t: ReturnType<DocumentsUi['useT']>;
}) {
  if (isFileTab(active)) return fileSheet?.tabs[active];
  return tools?.content ?? (active === 'fields' ? form ?? <p>{t('No form fields are available.')}</p>
    : <p>{t('Signing is unavailable for this PDF.')}</p>);
}

function PdfSheet({ ui, view, fileSheet, title, children, signing, form, tools, onClose }: PdfSheetProps) {
  const t = ui.useT();
  const { panel, panelOpen, sheetHeight } = view.state;
  const available = pdfSheetTabs({ ui, fileSheet, signing, form });
  if (!available.length) return children;
  const active = available.find((id) => id === panel) ?? available[0]!;
  const content = pdfSheetTab({ active, t, fileSheet, tools, form });
  return <ui.ViewerSheet overlay open={panelOpen} height={sheetHeight} active={active}
    tabs={available.map((id) => ({ id, label: t(tabLabels[id]) }))}
    onClose={onClose} onOpen={() => view.change({ panelOpen: true })} onResize={(sheetHeight) => view.change({ sheetHeight, panelOpen: true })}
    onSelect={(id) => {
      const panel = pdfViewerTabs.find((tab) => tab === id);
      if (panel) view.change({ panel });
    }}
    summary={tools?.summary ?? fileSheet?.summary ?? <strong>{title}</strong>} content={content}>{children}</ui.ViewerSheet>;
}

function PdfDocumentViewer({ ui, file, edits, viewer, bridge, id, view, info, fileSheet, title, onClose }: DocumentProps & { info: PdfInspection; ui: DocumentsUi }) {
  const group = useId();
  const pages = useMemo(() => formWidgets(info.fields), [info.fields]);
  const focused = view.state.focusedFormField;
  const interactiveForms = canEditPdf(info, file.electronicSigned);
  const form = { values: edits.values, onChange: interactiveForms ? edits.change : undefined, focused };
  const fieldList = pages.size ? <PdfFields ui={ui} form={form} pages={pages} focus={(focusedFormField) => view.change({ focusedFormField })} /> : undefined;
  const source = { bytes: edits.preview ?? file.bytes, viewer, searchable: info.hasTextLayer !== false || info.scanned === true, bridge, id, view,
    pageSizes: info.pageSizes, formFocus: focused ? info.fields.find(({ name }) => name === focused.name)?.widgets?.[focused.widget] : undefined,
    interactiveForms, formOverlay: (page: number) => {
      const entries = pages.get(page);
      return entries && <PdfFormPage ui={ui} form={form} entries={entries} group={group} />;
    },
  };
  const sheet = { ui, fileSheet, title, view, form: fieldList };
  if (!interactiveForms || ui.signingAvailable === false) return <PdfSheet {...sheet} onClose={onClose}><PdfViewer ui={ui} {...source} /></PdfSheet>;
  return <PdfSigningWorkspace ui={ui} bridge={bridge} id={id} values={edits.values} view={view} form={fieldList}>
    {(navigation, tools) => <PdfSheet {...sheet} onClose={onClose} signing tools={tools}><PdfViewer ui={ui} {...source} navigation={navigation} /></PdfSheet>}
  </PdfSigningWorkspace>;
}

function PdfDocumentContent(props: DocumentProps & { ui: DocumentsUi }) {
  const { useT, diagnostic } = props.ui;
  const t = useT();
  const { file, edits } = props;
  const { inspection } = file;
  const notice = file.electronicSigned ? 'Signed copy with flattened fields.' : pdfNotice({ inspection });
  return <>
    {notice && <p className="jini-office-pdf-notice" role="status">{t(notice)}</p>}
    {edits.status && <p className="jini-office-pdf-notice" role="status">{pdfErrorText(edits.status, t, value => diagnostic(value, t))}</p>}
    <div className="jini-office-pdf-workspace">
      {inspection.kind === 'ok' ? <PdfDocumentViewer {...props} info={inspection.value} />
        : <PdfSheet ui={props.ui} view={props.view} onClose={props.onClose} title={props.title} fileSheet={props.fileSheet}><div className="jini-office-pdf-viewer" /></PdfSheet>}
    </div>
  </>;
}

function includePdfBacklinks(fileSheet: Sheet['fileSheet'], RecordBacklinks: DocumentsUi['RecordBacklinks'], id: string) {
  if (!fileSheet) return;
  const { tabs, summary } = fileSheet;
  const render = (tab: FileDetailsTab) => <>{tabs[tab]}{tab === 'details' && <RecordBacklinks kind="pdf" id={id} />}</>;
  return { summary, tabs: { details: render('details'), tags: render('tags'), actions: render('actions') } };
}

function FormEditActions({ edits, t, ui }: { edits: Edits; t: ReturnType<DocumentsUi['useT']>; ui: DocumentsUi }) {
  if (!Object.keys(edits.values).length) return null;
  return <div className="jini-office-pdf-controls">
    <button disabled={edits.busy} onClick={() => void edits.run({ action: 'preview' })}>{t('Preview changes')}</button>
    <button disabled={edits.busy} onClick={() => void edits.run({ action: 'save' })}>{t('Save edited copy')}</button>
    {edits.savedId && <PdfLink className="jini-office-button" id={edits.savedId} ui={ui}>{t('Open edited copy')}</PdfLink>}
  </div>;
}

export default function PdfFile({ ui, usePdfViewHook = usePdfView, usePdfFileHook = usePdfFile, useFormEditsHook = useFormEdits, id, title, bridge, signRoute, onView, fileSheet }: Sheet & { id: string; bridge: PdfBridge; signRoute: boolean; onView?: ((view: PdfViewState) => void) | undefined } & { ui: DocumentsUi; usePdfViewHook?: typeof usePdfView | undefined; usePdfFileHook?: typeof usePdfFile | undefined; useFormEditsHook?: typeof useFormEdits | undefined }) {
  const { useT, selectAssistantObject, clearAssistantObject, diagnostic, RecordBacklinks } = ui;
  const t = useT();
  const view = usePdfViewHook(ui, bridge, id, signRoute && ui.signingAvailable !== false);
  useEffect(() => { onView?.(view.state); }, [onView, view.state]);
  const { file, error } = usePdfFileHook({ bridge, id });
  const linkedSheet = includePdfBacklinks(fileSheet, RecordBacklinks, id);
  const closeSheet = () => view.change({ panelOpen: false });
  const { page, focusedFieldId } = view.state;
  useEffect(() => {
    if (!title) return;
    selectAssistantObject({ kind: 'pdf', id, title, page, fieldId: focusedFieldId ?? undefined });
    return () => clearAssistantObject(id, 'pdf');
  }, [id, title, page, focusedFieldId]);
  const edits = useFormEditsHook({ bridge, id, invoke: ui.invoke, guardClose: ui.guardClose });
  const viewer = useMemo(() => ui.bindPdfViewer({ bridge }), [bridge, ui]);
  if (!file) return <div className="jini-office-pdf-document">
    <PdfSheet ui={ui} view={view} onClose={closeSheet} title={title} fileSheet={linkedSheet}>
      <div className="jini-office-pdf-viewer">{error ? <p role="alert">{pdfErrorText(error, t)}</p> : <p role="status">{t('Reading PDF…')}</p>}</div>
    </PdfSheet>
  </div>;
  return <section className="jini-office-pdf-document">
    <FormEditActions edits={edits} t={t} ui={ui} />
    {view.error && <p className="jini-office-pdf-notice" role="alert">{pdfErrorText(view.error, t, value => diagnostic(value, t))}</p>}
    <PdfDocumentContent ui={ui} key={id} file={file} edits={edits} viewer={viewer} id={id} bridge={bridge} view={view} title={title} fileSheet={linkedSheet} onClose={closeSheet} />
    {!fileSheet && <RecordBacklinks kind="pdf" id={id} />}
  </section>;
}
