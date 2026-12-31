import type { DocumentsUi, OfficeBridge } from './ports.js';
import { useCallback, useMemo, useRef, useState, type ComponentProps, type MouseEvent, type ReactNode } from 'react';
import type { LibraryBridge } from './ports.js';
import type { DeckSummary } from '../../slides.js';
import { libraryFileHref } from './ports.js';
import type { DeckDeleteControls } from './deck-delete.js';
import { DeckEditor } from './DeckEditor.js';
import { DeckTitleDialog } from './DeckTitleDialog.js';
import { importFiles } from './import-files.js';
import { leaveSaveText, useDeckList } from './live-decks.js';
import { deckIdFromHash, presentationFromHash, slidesHash } from '../../slides.js';
import { themes } from './slide-design.js';

function followDeck(ui: DocumentsUi, ref: string, title: string, event: MouseEvent<HTMLAnchorElement>) {
  // Modified clicks still follow the normal link so the user can open a separate browser tab.
  if (!ui.openDeck || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
  event.preventDefault();
  ui.openDeck(ref, title);
}

function DeckTile({ ui, deck }: { deck: DeckSummary } & { ui: DocumentsUi }) {
  const { useFormats } = ui;
  const { number, t } = useFormats();
  const theme = themes[deck.theme];
  const ref = deck.slug ?? deck.id;
  return <li><a className="jini-office-slide-tile" href={slidesHash(ref)} onClick={event => followDeck(ui, ref, deck.title, event)}>
    <div className="jini-office-slide-tile-cover" data-theme={deck.theme}>
      <strong>{deck.title}</strong>
    </div>
    <div className="jini-office-slide-tile-detail">{t(deck.slideCount === 1 ? '{count} slide' : '{count} slides', { count: number(deck.slideCount) })} <span>{t(theme.label)}</span></div>
  </a></li>;
}

function ImportedPresentations({ ui, library }: { library: LibraryBridge } & { ui: DocumentsUi }) {
  const { useT, useLibraryQuery } = ui;
  const t = useT();
  const read = useCallback(() => library.request({ type: 'list', filter: { query: '.pptx', limit: 100 } }), [library]);
  const result = useLibraryQuery({ bridge: library, read });
  if (result?.error) return <p role="alert">{t(result.error)}</p>;
  const presentations = result?.data?.items.filter(({ name }) => /\.pptx$/iu.test(name)) ?? [];
  if (!presentations.length) return null;
  return <section className="jini-office-slides-imports">
    <h2>{t('Imported presentations')}</h2>
    <ul>{presentations.map(({ id, name }) => <li key={id}><a href={libraryFileHref(id)}>{name}</a></li>)}</ul>
  </section>;
}

function usePresentationDrop(ui: DocumentsUi, library?: LibraryBridge, open?: OfficeBridge['importPresentation'], refresh?: () => void) {
  const { useFormats, useLibraryAction, useFileDrop, importMessage, dropLibraryFiles } = ui;
  const { t, locale } = useFormats();
  const action = useLibraryAction();
  const receive = (files: File[]) => void action.run({ work: async () => {
    if (open) {
      const summary = await importFiles(files, open, t);
      refresh?.();
      return summary;
    }
    const accepted = files.filter(({ name }) => /\.pptx$/iu.test(name));
    if (!accepted.length) throw new Error('Drop .pptx files');
    const summary = importMessage(await dropLibraryFiles(library!, accepted), t, locale);
    return [summary, accepted.length !== files.length ? t('Skipped unsupported files.') : ''].filter(Boolean).join(' ');
  } });
  const drop = useFileDrop(receive, !(library || open) || action.busy);
  return { ...drop, ...action, receive };
}

function PresentationDropStatus({ ui, drop }: { drop: ReturnType<typeof usePresentationDrop> } & { ui: DocumentsUi }) {
  const { useT } = ui;
  const t = useT();
  return <>
    {drop.error && <p role="alert">{t(drop.error)}</p>}
    {drop.status && <p role="status">{drop.status}</p>}
  </>;
}

function DeckImportArea({ ui, drop, templates }: { templates: boolean; ui: DocumentsUi; drop: ReturnType<typeof usePresentationDrop> }) {
  const { useT, FileDropHint } = ui;
  const t = useT();
  return <div className="jini-office-deck-drop" data-over={drop.over || undefined}>
    <FileDropHint label={templates ? t('Drop .pptx or .potx files') : t('Drop .pptx files')} over={drop.over} busy={drop.busy} />
  </div>;
}

function ImportButton({ ui, disabled, receive, templates }: { ui: DocumentsUi; disabled: boolean; receive(files: File[]): void; templates: boolean }) {
  const { useT } = ui;
  const t = useT();
  const input = useRef<HTMLInputElement>(null);
  return <>
    <input ref={input} hidden type="file" accept={templates ? '.pptx,.potx' : '.pptx'} multiple onChange={event => {
      const files = [...event.currentTarget.files ?? []];
      event.currentTarget.value = '';
      if (files.length) receive(files);
    }} />
    <button type="button" className="jini-office-button" disabled={disabled} onClick={() => input.current?.click()}>{t('Import files')}</button>
  </>;
}

function DeckListResults({ ui, decks, error }: { ui: DocumentsUi; decks: DeckSummary[] | undefined; error: string }) {
  const { useT, EmptyState } = ui;
  const t = useT();
  if (!decks) return error ? null : <p role="status">{t('Loading decks…')}</p>;
  if (!decks.length) return <EmptyState title={t('No decks yet')} hint={t('Create a deck or ask the assistant to outline one.')} />;
  return <ul>{decks.map(deck => <DeckTile ui={ui} key={deck.id} deck={deck} />)}</ul>;
}

function DeckList({ ui, useDeckListHook = useDeckList, usePresentationDropHook = usePresentationDrop, bridge }: { bridge: OfficeBridge } & { ui: DocumentsUi; useDeckListHook?: typeof useDeckList; usePresentationDropHook?: typeof usePresentationDrop }) {
  const { useT, PageHeading, IconButton } = ui;
  const t = useT();
  const { value: decks, error, refresh } = useDeckListHook(bridge.decks);
  const { library, importPresentation } = bridge;
  const drop = usePresentationDropHook(ui, library, importPresentation, refresh);
  const [creating, setCreating] = useState(false);
  return <section className="jini-office-deck-list" {...drop.handlers}>
    <PageHeading title={t('Slides')} actions={<>
      {(library || importPresentation) && <ImportButton ui={ui} disabled={drop.busy} receive={drop.receive} templates={Boolean(importPresentation)} />}
      <IconButton icon="add-line" label={t('New deck')} onClick={() => setCreating(true)} />
    </>} />
    {drop.over && <DeckImportArea ui={ui} drop={drop} templates={Boolean(importPresentation)} />}
    {error && <div><p role="alert">{t(error)}</p><button className="jini-office-button" type="button" onClick={refresh}>{t('Retry')}</button></div>}
    <PresentationDropStatus ui={ui} drop={drop} />
    {library && <ImportedPresentations ui={ui} library={library} />}
    <DeckListResults ui={ui} decks={decks} error={error} />
    {creating && <DeckTitleDialog ui={ui} onClose={() => setCreating(false)} onSave={async (title) => {
      const { id, slug } = await ui.createDeck(title);
      if (ui.openDeck) ui.openDeck(slug ?? id, title);
      else location.hash = slidesHash(slug ?? id);
    }} />}
  </section>;
}

/** Shows a failed last save on this page, unless the host takes it. */
function useLeaveSaves(bridge?: OfficeBridge) {
  const [failure, setFailure] = useState<{ problem: unknown; title: string }>();
  const observed = useMemo(() => !bridge || bridge.onLeaveSave ? bridge : {
    ...bridge,
    onLeaveSave: (saving: Promise<void>, { title }: { title: string }) => {
      setFailure(undefined);
      saving.catch((problem: unknown) => setFailure({ problem, title }));
    },
  }, [bridge]);
  return { failure, bridge: observed };
}

export default function SlidesPage({ ui, bridge: hostBridge, itemId, onRequestDelete, editor, headingLevel, boxGestures, useLeaveSavesHook = useLeaveSaves }: {
  bridge?: OfficeBridge; itemId?: string; ui: DocumentsUi;
  /** Replaces the editor layout, like `DeckEditor` children. */
  editor?: ReactNode;
  headingLevel?: ComponentProps<typeof DeckEditor>["headingLevel"];
  /** Opt-in: see `DeckEditor`. */
  boxGestures?: ComponentProps<typeof DeckEditor>["boxGestures"];
  useLeaveSavesHook?: typeof useLeaveSaves;
} & Pick<DeckDeleteControls, 'onRequestDelete'>) {
  const { useT, usePageHash } = ui;
  const t = useT();
  const hash = usePageHash();
  const { bridge, failure } = useLeaveSavesHook(hostBridge);
  if (!bridge) return <p role="status">{t('Slides are unavailable.')}</p>;
  const routedId = deckIdFromHash(hash);
  const item = itemId ?? routedId;
  const page = item ? <DeckEditor ui={ui} headingLevel={headingLevel} key={item} bridge={bridge} id={item} routeHash={itemId === undefined ? hash : undefined} onRequestDelete={onRequestDelete} presentation={item === routedId ? presentationFromHash(hash) : undefined} boxGestures={boxGestures}>{editor}</DeckEditor>
    : <DeckList ui={ui} bridge={bridge} />;
  return <>
    {failure && <p role="alert">{leaveSaveText({ ...failure, t })}</p>}
    {page}
  </>;
}
