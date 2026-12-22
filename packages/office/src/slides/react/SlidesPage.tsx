import type { DocumentsUi, OfficeBridge } from './ports.js';
import { useCallback, useState, type ReactNode } from 'react';
import type { LibraryBridge } from './ports.js';
import type { DeckSummary } from '../../slides.js';
import { libraryFileHref } from './ports.js';
import type { DeckDeleteControls } from './deck-delete.js';
import { DeckEditor } from './DeckEditor.js';
import { DeckTitleDialog } from './DeckTitleDialog.js';
import { useDeckList } from './live-decks.js';
import { deckIdFromHash, presentationFromHash, slidesHash } from '../../slides.js';
import { themes } from './slide-design.js';

function DeckTile({ ui, deck }: { deck: DeckSummary } & { ui: DocumentsUi }) {
  const { useFormats } = ui;
  const { number, t } = useFormats();
  const theme = themes[deck.theme];
  return <li><a className="jini-office-slide-tile" href={slidesHash(deck.slug ?? deck.id)}>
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

function usePresentationDrop(ui: DocumentsUi, library?: LibraryBridge) {
  const { useFormats, useLibraryAction, useFileDrop, importMessage, dropLibraryFiles } = ui;
  const { t, locale } = useFormats();
  const action = useLibraryAction();
  const drop = useFileDrop((files) => void action.run({ work: async () => {
    const accepted = files.filter(({ name }) => /\.pptx$/iu.test(name));
    if (!accepted.length) throw new Error('Drop PowerPoint (.pptx) files');
    const summary = importMessage(await dropLibraryFiles(library!, accepted), t, locale);
    return [summary, accepted.length !== files.length ? t('Skipped unsupported files.') : ''].filter(Boolean).join(' ');
  } }), !library || action.busy);
  return { ...drop, ...action };
}

function PresentationDropStatus({ ui, drop }: { drop: ReturnType<typeof usePresentationDrop> } & { ui: DocumentsUi }) {
  const { useT } = ui;
  const t = useT();
  return <>
    {drop.error && <p role="alert">{t(drop.error)}</p>}
    {drop.status && <p role="status">{drop.status}</p>}
  </>;
}

function DeckList({ ui, useDeckListHook = useDeckList, usePresentationDropHook = usePresentationDrop, bridge }: { bridge: OfficeBridge } & { ui: DocumentsUi; useDeckListHook?: typeof useDeckList; usePresentationDropHook?: typeof usePresentationDrop }) {
  const { useT, PageHeading, IconButton, FileDropHint, EmptyState } = ui;
  const t = useT();
  const { value: decks, error } = useDeckListHook(bridge.decks);
  const { library } = bridge;
  const drop = usePresentationDropHook(ui, library);
  const [creating, setCreating] = useState(false);
  return <section className="jini-office-deck-list" {...drop.handlers}>
    <PageHeading title={t('Slides')} actions={<IconButton className="jini-office-button is-primary" label={t('New deck')} icon="add-line" onClick={() => setCreating(true)} />} />
    {library && <FileDropHint label={t('Drop PowerPoint (.pptx) files')} over={drop.over} busy={drop.busy} />}
    {error && <p role="alert">{t(error)}</p>}
    <PresentationDropStatus ui={ui} drop={drop} />
    {library && <ImportedPresentations ui={ui} library={library} />}
    {decks ? (decks.length ? <ul>{decks.map((deck) => <DeckTile ui={ui} key={deck.id} deck={deck} />)}</ul>
      : <EmptyState title={t('No decks yet')} hint={t('Create a deck or ask the assistant to outline one.')} />) : !error && <p role="status">{t('Loading decks…')}</p>}
    {creating && <DeckTitleDialog ui={ui} onClose={() => setCreating(false)} onSave={async (title) => {
      const { id, slug } = await ui.createDeck(title);
      location.hash = slidesHash(slug ?? id);
    }} />}
  </section>;
}

export default function SlidesPage({ ui, bridge, itemId, onRequestDelete, editor }: {
  bridge?: OfficeBridge; itemId?: string; ui: DocumentsUi;
  /** Replaces the editor layout, like `DeckEditor` children. */
  editor?: ReactNode;
} & Pick<DeckDeleteControls, 'onRequestDelete'>) {
  const { useT, usePageHash } = ui;
  const t = useT();
  const hash = usePageHash();
  if (!bridge) return <p role="status">{t('Slides are unavailable.')}</p>;
  const routedId = deckIdFromHash(hash);
  const item = itemId ?? routedId;
  return item ? <DeckEditor ui={ui} key={item} bridge={bridge} id={item} onRequestDelete={onRequestDelete} presentation={item === routedId ? presentationFromHash(hash) : undefined}>{editor}</DeckEditor>
    : <DeckList ui={ui} bridge={bridge} />;
}
