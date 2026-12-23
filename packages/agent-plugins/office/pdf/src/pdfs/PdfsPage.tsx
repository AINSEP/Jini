import type { DocumentsUi } from '../ports.js';
import { lazy, Suspense, useEffect, useRef, useState, type DragEvent } from 'react';
import { describePdfError, pdfErrorText } from '../pdf/pdf-errors.js';
import { PdfLink } from '../pdf/PdfLink.js';
import type { LibraryBridge } from '../ports.js';
import type { PdfBridge, PdfListEntry } from '@jini-ai/office/pdf';
import { defaultPdfBytes, pdfIdFromHash, pdfsHash } from '@jini-ai/office/pdf';

const PdfFile = lazy(() => import('../pdf/PdfFile.js'));

type Ports = { pdf: PdfBridge; library: LibraryBridge };
type Action = ReturnType<typeof usePageAction>;
type Dialog = { type: 'rename' | 'trash'; entry: PdfListEntry };

const isPdf = (file: File) => file.type === 'application/pdf' || /\.pdf$/iu.test(file.name);

/** Every PDF in Library, refreshed when PDFs, signing drafts or Library items change. */
function usePdfList(_ui: DocumentsUi, { pdf, library }: Ports, revision: number) {
  const [entries, setEntries] = useState<PdfListEntry[]>();
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    let generation = 0;
    const read = () => {
      const current = ++generation;
      void pdf.list({}).then((next) => {
        if (!live || current !== generation) return;
        setEntries(next);
        setError('');
      }, (problem: unknown) => { if (live && current === generation) setError(describePdfError(problem, 'Could not load PDFs.')); });
    };
    read();
    const stopPdf = pdf.onChanged({ listener: read });
    const stopLibrary = library.onChanged({ listener: read });
    return () => { live = false; stopPdf(); stopLibrary(); };
  }, [pdf, library, revision]);
  return { entries, error };
}

function SigningBadge({ ui, signing: { pending, fields, signedCopyId } }: Pick<PdfListEntry, 'signing'> & { ui: DocumentsUi }) {
  const { useT, Glyph } = ui;
  const t = useT();
  if (signedCopyId) return <span className="jini-office-pdfs-badge" data-tone="success"><Glyph name="check-double-line" size={14} />{t('Signed')}</span>;
  if (pending > 0) return <span className="jini-office-pdfs-badge" data-tone="warning"><Glyph name="edit-2-line" size={14} />
    {t(pending === 1 ? '{count} field to sign' : '{count} fields to sign', { count: pending })}</span>;
  if (fields > 0) return <span className="jini-office-pdfs-badge"><Glyph name="checkbox-circle-line" size={14} />{t('Ready to finish')}</span>;
  return null;
}

function StatusBadges({ ui, entry }: { entry: PdfListEntry } & { ui: DocumentsUi }) {
  const { useT, Glyph } = ui;
  const t = useT();
  const signing = ui.signingAvailable !== false;
  return <span className="jini-office-pdfs-badges">
    {signing && entry.signed && <span className="jini-office-pdfs-badge" data-tone="success"><Glyph name="quill-pen-line" size={14} />{t('Signed copy')}</span>}
    {signing && <SigningBadge ui={ui} signing={entry.signing} />}
    {entry.status === 'draft' && <span className="jini-office-pdfs-badge"><Glyph name="draft-line" size={14} />{t('Assistant draft')}</span>}
    {entry.status === 'shared' && <span className="jini-office-pdfs-badge" data-tone="accent"><Glyph name="sparkling-2-line" size={14} />{t('Shared with the assistant')}</span>}
  </span>;
}

function EntryMeta({ ui, entry }: { entry: PdfListEntry } & { ui: DocumentsUi }) {
  const { useFormats, formatSize } = ui;
  const { t, locale } = useFormats();
  const parts = [
    // A file that could not be read has no count, so the row says nothing about pages.
    entry.pages !== null && t(entry.pages === 1 ? '{count} page' : '{count} pages', { count: entry.pages.toLocaleString(locale) }),
    entry.created && new Date(entry.created).toLocaleDateString(locale, { dateStyle: 'medium' }),
    entry.size !== undefined && formatSize({ size: entry.size }, locale),
  ].filter(Boolean);
  return <small className="jini-office-pdfs-meta">{parts.join(' · ')}</small>;
}

/** Share, rename, download and trash. Shared with every row and the open viewer. */
function EntryTools({ ui, entry, action, choose }: { entry: PdfListEntry; ports: Ports; action: Action; choose: (dialog: Dialog) => void } & { ui: DocumentsUi }) {
  const { useT, IconButton } = ui;
  const t = useT();
  const shared = entry.status === 'shared';
  const name = entry.name;
  return <div className="jini-office-pdfs-tools">
    <IconButton label={shared ? t('Stop sharing {name} with the assistant', { name }) : t('Share {name} with the assistant', { name })}
      icon={shared ? 'sparkling-2-fill' : 'sparkling-2-line'} aria-pressed={shared} disabled={action.busy}
      onClick={() => void action.run({ work: async () => {
        await ui.sharePdf({ id: entry.id, shared: !shared });
        return shared ? t('{name} is private again.', { name }) : t('The assistant can now use {name}.', { name });
      } })} />
    <IconButton label={t('Rename {name}', { name })} icon="edit-line" disabled={action.busy} onClick={() => choose({ type: 'rename', entry })} />
    <IconButton label={t('Download {name}', { name })} icon="download-2-line" disabled={action.busy}
      onClick={() => void action.run({ work: async () => {
        const saved = await ui.exportLibraryFile(entry.id);
        return saved ? t('Saved a copy of {name}.', { name }) : undefined;
      } })} />
    <IconButton label={t('Move {name} to Trash', { name })} icon="delete-bin-line" disabled={action.busy} onClick={() => choose({ type: 'trash', entry })} />
  </div>;
}

function catalogLibraryFailure(error: unknown, describe: DocumentsUi['libraryError']) {
  return describe({ error });
}

function EntryDialog({ ui, dialog, close, done }: { dialog: Dialog; ports: Ports; close: () => void; done: (message: string) => void } & { ui: DocumentsUi }) {
  const { useT, libraryError, PageDialog, Glyph } = ui;
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { entry } = dialog;
  const rename = dialog.type === 'rename';
  const submit = async (fields: FormData) => {
    setBusy(true);
    setError('');
    try {
      if (rename) {
        const renamed = await ui.renamePdf({ id: entry.id, name: String(fields.get('name') ?? '') });
        done(t('Renamed to {name}.', { name: renamed.name }));
      } else {
        await ui.trashLibraryFile(entry.id);
        done(t('Moved {name} to Trash.', { name: entry.name }));
      }
      close();
    } catch (problem) { setError(catalogLibraryFailure(problem, libraryError)); }
    finally { setBusy(false); }
  };
  return <PageDialog title={rename ? t('Rename PDF') : t('Move to Trash')} close={close}>
    <form className="jini-office-pdfs-form" onSubmit={(event) => { event.preventDefault(); void submit(new FormData(event.currentTarget)); }}>
      {rename ? <label>{t('Name')}<input name="name" maxLength={240} required autoFocus defaultValue={entry.name} /></label>
        : <p>{t('Move {name} to Trash? You can restore it from Trash.', { name: entry.name })}</p>}
      {error && <p role="alert">{t(error)}</p>}
      <footer>
        <button type="button" className="jini-office-button" onClick={close}><Glyph name="close-line" size={16} />{t('Cancel')}</button>
        <button type="submit" className={rename ? 'jini-office-button is-primary' : 'jini-office-button is-danger'} disabled={busy}>
          <Glyph name={rename ? 'check-line' : 'delete-bin-line'} size={16} />{rename ? t('Rename') : t('Move to Trash')}
        </button>
      </footer>
    </form>
  </PageDialog>;
}

/**
 * Status and errors belong to the view that started the action (the list or one open PDF),
 * so a message never follows the user into another PDF.
 */
function usePageAction(ui: DocumentsUi, view: string | undefined) {
  const { useLibraryAction } = ui;
  const action = useLibraryAction();
  const [owner, setOwner] = useState(view);
  const current = owner === view;
  return {
    busy: action.busy, status: current ? action.status : '', error: current ? action.error : '',
    run: ({ work, scope = view }: { work: () => Promise<string | void>; scope?: string | undefined }) => {
      setOwner(scope);
      return action.run({ work });
    },
  };
}

function useImports(ui: DocumentsUi, { pdf, library }: Ports, action: Action, changed: () => void) {
  const { useFormats, importMessage } = ui;
  const { t, locale } = useFormats();
  const [importing, setImporting] = useState(false);
  /** Only imports switch the drop zone to "Importing PDFs…"; other page actions just disable it. */
  const importWork = (work: () => Promise<string | void>) => void action.run({ work: async () => {
    setImporting(true);
    try { return await work(); } finally { setImporting(false); }
  } });
  const drop = (files: File[]) => {
    const pdfs = files.filter(isPdf);
    const accepted = pdfs.filter(file => file.size <= (ui.maxPdfBytes ?? defaultPdfBytes));
    const skipped = files.length - pdfs.length;
    const tooLarge = pdfs.length - accepted.length;
    importWork(async () => {
      const note = skipped ? t(skipped === 1 ? 'Skipped {count} file that is not a PDF.' : 'Skipped {count} files that are not PDFs.', { count: skipped }) : '';
      const sizeNote = tooLarge ? t('Skipped {count} PDF files over the size limit.', { count: tooLarge }) : '';
      if (!accepted.length) return [note, sizeNote].filter(Boolean).join(' ');
      const result = await ui.dropLibraryFiles(library, accepted);
      if (result.imported) changed();
      return [importMessage(result, t, locale), note, sizeNote].filter(Boolean).join(' ');
    });
  };
  const pick = () => importWork(async () => {
    const added = await ui.pickPdfs(pdf);
    if (!added.length) return;
    changed();
    return t(added.length === 1 ? 'Imported {count} PDF.' : 'Imported {count} PDFs.', { count: added.length.toLocaleString(locale) });
  });
  return { drop, pick, importing };
}

function DropZone({ ui, busy, importing, pick, drop }: { busy: boolean; importing: boolean; pick: () => void; drop: (files: File[]) => void } & { ui: DocumentsUi }) {
  const { useT, Glyph } = ui;
  const t = useT();
  const [over, setOver] = useState(false);
  const depth = useRef(0);
  const hasFiles = (event: DragEvent) => event.dataTransfer.types.includes('Files');
  return <button type="button" className="jini-office-pdfs-drop" data-over={over} disabled={busy} onClick={pick}
    onDragEnter={(event) => { if (hasFiles(event)) { depth.current++; setOver(true); } }}
    onDragLeave={() => { depth.current = Math.max(0, depth.current - 1); if (!depth.current) setOver(false); }}
    onDragOver={(event) => { if (hasFiles(event)) event.preventDefault(); }}
    onDrop={(event) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      event.stopPropagation();
      depth.current = 0;
      setOver(false);
      drop(Array.from(event.dataTransfer.files));
    }}>
    <Glyph name={importing ? 'loader-4-line' : 'file-upload-line'} size={34} />
    <strong>{importing ? t('Importing PDFs…') : over ? t('Release to add these PDFs') : t('Drop PDFs here')}</strong>
    <span>{t('or click to choose files.')}</span>
  </button>;
}

function PdfRow({ ui, entry, ...tools }: { entry: PdfListEntry } & Omit<Parameters<typeof EntryTools>[0], 'entry'> & { ui: DocumentsUi }) {
  const { useT, Glyph } = ui;
  const t = useT();
  return <li className="jini-office-pdfs-row">
    <Glyph name="file-pdf-2-line" size={24} />
    <div className="jini-office-pdfs-row-name">
      <PdfLink ui={ui} id={entry.id} title={t('Open {name}', { name: entry.name })}>{entry.name}</PdfLink>
      <EntryMeta ui={ui} entry={entry} />
    </div>
    <StatusBadges ui={ui} entry={entry} />
    <EntryTools ui={ui} entry={entry} {...tools} />
  </li>;
}

function PdfResults({ ui, entries, query, ...tools }: { entries?: PdfListEntry[] | undefined; query: string } & Omit<Parameters<typeof EntryTools>[0], 'entry'> & { ui: DocumentsUi }) {
  const { useT, EmptyState } = ui;
  const t = useT();
  if (!entries) return <p role="status">{t('Loading PDFs…')}</p>;
  const needle = query.trim().toLowerCase();
  const shown = needle ? entries.filter(({ name }) => name.toLowerCase().includes(needle)) : entries;
  if (!shown.length) return <EmptyState title={entries.length ? t('No PDFs match your search') : t('No PDFs yet')}
    hint={entries.length ? t('Try another name.')
      : t(ui.signingAvailable === false ? 'Drop a PDF above to read or fill it.' : 'Drop a PDF above to read, fill or sign it.')} />;
  return <ul className="jini-office-pdfs-rows" aria-label={t('PDFs')}>
    {shown.map((entry) => <PdfRow ui={ui} key={entry.id} entry={entry} {...tools} />)}
  </ul>;
}

/** The page's status line and errors, shown under the heading. */
function PageNotices({ ui, notices }: { notices: string[] } & { ui: DocumentsUi }) {
  const { useT } = ui;
  const t = useT();
  const [error, status] = notices;
  return <>
    {error && <p role="alert">{pdfErrorText(error, t)}</p>}
    {status && <p role="status" className="jini-office-pdfs-badge jini-office-pdfs-status">{status}</p>}
  </>;
}

function PdfOpen({ ui, id, signRoute, entry, notices, ...tools }: { id: string; signRoute: boolean; entry?: PdfListEntry | undefined; notices: string[] } & Omit<Parameters<typeof EntryTools>[0], 'entry'> & { ui: DocumentsUi }) {
  const { useT, IconButton } = ui;
  const t = useT();
  const signedCopy = ui.signingAvailable === false ? undefined : entry?.signing.signedCopyId;
  return <section className="jini-office-pdfs-open">
    <header className="jini-office-pdfs-open-head">
      <IconButton label={t('Go back')} icon="arrow-left-line" onClick={() => { if (ui.openPdfRoute) ui.openPdfRoute(); else void ui.invoke('files.back', { fromViewer: true }); }} />
      <div className="jini-office-pdfs-row-name">
        <h1>{entry?.name ?? t('PDF')}</h1>
        {entry && <EntryMeta ui={ui} entry={entry} />}
      </div>
      {entry && <StatusBadges ui={ui} entry={entry} />}
      {signedCopy && <IconButton label={t('Open the signed copy')} icon="quill-pen-line" onClick={() => openPdfRoute(ui, signedCopy)} />}
      {entry && <EntryTools ui={ui} entry={entry} {...tools} />}
    </header>
    <PageNotices ui={ui} notices={notices} />
    <Suspense fallback={<p role="status">{t('Loading PDF viewer…')}</p>}><PdfFile ui={ui} key={id} id={id} title={entry?.name} bridge={tools.ports.pdf} signRoute={signRoute} /></Suspense>
  </section>;
}

export default function PdfsPage(ports: Ports & { ui: DocumentsUi; usePdfListHook?: typeof usePdfList | undefined; usePageActionHook?: typeof usePageAction | undefined; useImportsHook?: typeof useImports | undefined }) {
  const { ui, usePdfListHook = usePdfList, usePageActionHook = usePageAction, useImportsHook = useImports } = ports;
  const { useT, usePageHash, PageHeading, Glyph } = ui;
  const t = useT();
  const hash = usePageHash();
  const id = pdfIdFromHash(hash);
  const [revision, setRevision] = useState(0);
  const { entries, error } = usePdfListHook(ui, ports, revision);
  const action = usePageActionHook(ui, id);
  const reload = () => setRevision(current => current + 1);
  const imports = useImportsHook(ui, ports, action, reload);
  const [query, setQuery] = useState('');
  const [dialog, choose] = useState<Dialog>();
  const tools = { ports, action, choose };
  /** Dialog results share the action status line, so the newest message always wins. */
  const done = (message: string) => {
    const leaving = dialog?.type === 'trash' && dialog.entry.id === id;
    void action.run({ work: async () => message, scope: leaving ? undefined : id });
    if (leaving) openPdfRoute(ui);
  };
  const notices = [action.error || error, action.status];
  return <div className="jini-office-pdfs" onDragOver={(event) => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); }}
    onDrop={(event) => {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      if (!action.busy) imports.drop(Array.from(event.dataTransfer.files));
    }}>
    {id ? <PdfOpen ui={ui} id={id} signRoute={hash.split('?')[0]?.endsWith('/sign') === true} entry={entries?.find((entry) => entry.id === id)} notices={notices} {...tools} /> : <section className="jini-office-pdfs-list">
      <PageHeading title={t('PDFs')} />
      <PageNotices ui={ui} notices={notices} />
      {error && <button className="jini-office-button" type="button" onClick={reload}>{t('Retry')}</button>}
      <DropZone ui={ui} busy={action.busy} importing={imports.importing} pick={imports.pick} drop={imports.drop} />
      <div className="jini-office-pdfs-filters">
        <Glyph name="search-line" size={16} />
        <input type="search" aria-label={t('Search PDFs')} placeholder={t('Search by name')} maxLength={240} value={query}
          onChange={(event) => setQuery(event.target.value)} />
      </div>
      <PdfResults ui={ui} entries={entries} query={query} {...tools} />
    </section>}
    {dialog && <EntryDialog ui={ui} dialog={dialog} ports={ports} close={() => choose(undefined)} done={done} />}
  </div>;
}


function openPdfRoute(ui: DocumentsUi, id?: string) {
  if (ui.openPdfRoute) ui.openPdfRoute(id);
  else location.hash = pdfsHash(id);
}
