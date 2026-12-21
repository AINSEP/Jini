import { isStaleChunkError, loadBrowserChunk, reloadCurrentTab, staleChunkTitle, STALE_CHUNK_MESSAGE } from '@jini-ai/core/stale-chunk';
import type { DocumentsUi } from './ports.js';
import { useRef, useState } from 'react';
import type { WorkbookPickerPorts } from './ports.js';
import { blankSlide, deckTheme, isHtmlDeck, slideContent, type DecksBridge, type DeckEditRequest, type SlideContent, type SlideDeck } from '../../slides.js';
import { DeckDeleteControl, type DeckDeleteControls } from './DeckDeleteControl.js';
import { DeckTitleDialog } from './DeckTitleDialog.js';
import type { ExportFormat } from './export.js';
import { useEditorFullscreen } from './fullscreen.js';
import { HtmlDeckTools } from './HtmlDeckTools.js';
import { HtmlSlideFrame } from './HtmlSlide.js';
import { slideError, useDeck } from './live-decks.js';
import { Presenter } from './Presenter.js';
import { slidesHash, type presentationFromHash } from '../../slides.js';
import { layoutLabels, themes } from './slide-design.js';
import { SlideInspector } from './SlideInspector.js';
import { SlidePreview } from './SlidePreview.js';

export type OfficeBridge = WorkbookPickerPorts & { decks: DecksBridge } & Pick<DeckDeleteControls, 'deleteDeck'>;
type Mutation = DeckEditRequest;
type Draft = { revision: number; id: string; base: SlideContent; content: SlideContent };
type Write = (request: Mutation) => Promise<SlideDeck>;
type FilmstripEdit = 'add' | 'up' | 'down' | 'remove' | 'duplicate';

function useDeckAction() {
  const lock = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [chunkFailed, setChunkFailed] = useState(false);
  const run = async (work: () => Promise<unknown>) => {
    if (lock.current) return;
    lock.current = true;
    setPending(true);
    clear();
    try { await work(); }
    catch (problem) {
      // Retain the chunk classification after the async export action catches the rejection.
      setChunkFailed(isStaleChunkError(problem));
      setError(slideError(problem, 'Could not complete this deck action.'));
    }
    finally { lock.current = false; setPending(false); }
  };
  function clear() {
    setError('');
    setChunkFailed(false);
  }
  return { pending, error, chunkFailed, run, clear };
}

function DeckToolbar({ ui, useEditorFullscreenHook = ui.useFullscreen ?? useEditorFullscreen, deck, slideId, disabled, bridge, write, present, action, deleteDeck, onRequestDelete }: {
  deck: SlideDeck; slideId: string; disabled: boolean; bridge: DecksBridge; write: Write; present: () => void; action: ReturnType<typeof useDeckAction>;
} & { ui: DocumentsUi; useEditorFullscreenHook?: typeof useEditorFullscreen } & DeckDeleteControls) {
  const { useT, IconButton, Glyph } = ui;
  const t = useT();
  const [renaming, setRenaming] = useState<number>();
  const { fullscreen, toggle } = useEditorFullscreenHook();
  const target = { id: deck.id, revision: deck.revision };
  const exportAs = (format: ExportFormat) => action.run(async () => {
    const { downloadDeck } = await loadBrowserChunk(() => import('./delivery.js'), window);
    await downloadDeck(ui, deck, format, format === 'png' ? slideId : undefined);
  });
  return <header className="jini-office-slide-toolbar" data-fullscreen={fullscreen ? 'true' : undefined}>
    <div className="jini-office-slide-toolbar-title">
      {disabled ? <IconButton label={t('All decks')} icon="arrow-left-line" disabled />
        : <a className="jini-office-icon-button" href={slidesHash()} title={t('All decks')} aria-label={t('All decks')}><Glyph name="arrow-left-line" size={16} /></a>}
      <h1>{deck.title}</h1>
      <IconButton label={t('Rename')} icon="edit-line" disabled={disabled} onClick={() => setRenaming(deck.revision)} />
    </div>
    <div className="jini-office-slide-actions">
      {isHtmlDeck(deck) ? <HtmlDeckTools ui={ui} deck={deck} bridge={bridge} write={write} disabled={disabled} slideId={slideId} /> : <label className="jini-office-slide-theme">{t('Theme')}<select value={deck.theme} disabled={disabled} onChange={(event) => {
        const theme = deckTheme.parse(event.currentTarget.value);
        void action.run(() => write({ type: 'apply_theme', ...target, theme }));
      }}>{deckTheme.options.map((theme) => <option key={theme} value={theme}>{t(themes[theme].label)}</option>)}</select></label>}
      <IconButton label={t('Undo')} icon="arrow-go-back-line" disabled={disabled || !deck.canUndo}
        onClick={() => void action.run(() => write({ type: 'undo', ...target }))} />
      <IconButton label={fullscreen ? t('Exit full screen') : t('Full screen')} icon={fullscreen ? 'fullscreen-exit-line' : 'fullscreen-line'} onClick={toggle} />
      <IconButton label={t('Export PPTX')} icon="file-ppt-2-line" disabled={disabled} onClick={() => void exportAs('pptx')} />
      <IconButton label={t('Export PDF')} icon="file-pdf-2-line" disabled={disabled} onClick={() => void exportAs('pdf')} />
      <IconButton label={t('Export slide PNG')} icon="image-line" disabled={disabled} onClick={() => void exportAs('png')} />
      <IconButton label={t('Present')} icon="play-line" disabled={disabled} onClick={present} />
      <DeckDeleteControl ui={ui} deck={deck} disabled={disabled} run={action.run} deleteDeck={deleteDeck} onRequestDelete={onRequestDelete} />
    </div>
    {renaming !== undefined && <DeckTitleDialog ui={ui} title={deck.title} onClose={() => setRenaming(undefined)}
      onSave={async (title) => { await write({ type: 'rename', id: deck.id, revision: renaming, title }); }} />}
  </header>;
}

function Filmstrip({ ui, deck, bridge, index, disabled, select, edit }: {
  deck: SlideDeck; bridge: DecksBridge; index: number; disabled: boolean; select: (id: string) => void;
  edit: (operation: FilmstripEdit) => void;
} & { ui: DocumentsUi }) {
  const { useT, pageEntity } = ui;
  const t = useT();
  const designed = isHtmlDeck(deck);
  return <nav className="jini-office-slide-filmstrip" aria-label={t('Deck slides')}>
    <button type="button" className="jini-office-button is-tonal" onClick={() => edit('add')} disabled={disabled}>{t('Add slide')}</button>
    <ol>
      {deck.slides.map(({ id, content }, position) => <li key={id} {...pageEntity({ kind: 'slide', id, parentId: deck.id, page: position + 1, revision: deck.revision, title: content.title })}>
        <button type="button" disabled={disabled && position !== index} aria-current={position === index ? 'step' : undefined}
          aria-label={t('Slide {position} · {title}', { position: position + 1, title: content.title || t('Untitled slide') })}
          onClick={() => select(id)} className="jini-office-slide-thumbnail">
          <span className="jini-office-slide-thumbnail-number">{position + 1}</span>
          {designed ? <HtmlSlideFrame ui={ui} bridge={bridge} deck={deck} index={position} miniature />
            : <span className="jini-office-slide-thumbnail-cover" data-theme={deck.theme}>
            <small>{t(layoutLabels[content.layout])}</small>
            <strong>{content.title || t('Untitled slide')}</strong>
          </span>}
        </button>
      </li>)}
    </ol>
    <div className="jini-office-slide-actions">
      <button type="button" className="jini-office-button" disabled={disabled || index <= 0} onClick={() => edit('up')}>{t('Move up')}</button>
      <button type="button" className="jini-office-button" disabled={disabled || index >= deck.slides.length - 1} onClick={() => edit('down')}>{t('Move down')}</button>
      <button type="button" className="jini-office-button" disabled={disabled} onClick={() => edit('duplicate')}>{t('Duplicate slide')}</button>
      <button type="button" className="jini-office-button" disabled={disabled || deck.slides.length === 1} onClick={() => edit('remove')}>{t('Remove slide')}</button>
    </div>
  </nav>;
}

function rebaseSlide(draft: Draft | undefined, deck: SlideDeck) {
  if (!draft || draft.revision === deck.revision) return draft;
  const base = deck.slides.find(({ id }) => id === draft.id)?.content;
  if (!base || JSON.stringify(base) !== JSON.stringify(draft.base)) return draft;
  return { ...draft, base, revision: deck.revision };
}

function useSlideDraft(deck: SlideDeck) {
  const [selected, select] = useState<string>();
  const [local, setDraft] = useState<Draft>();
  const draft = rebaseSlide(local, deck);
  const index = Math.max(0, deck.slides.findIndex(({ id }) => id === (draft?.id ?? selected)));
  const slide = deck.slides[index]!;
  const isStale = draft !== undefined && draft.revision !== deck.revision;
  const edit = (content: SlideContent) => {
    if (!isStale && JSON.stringify(slide.content) === JSON.stringify(content)) setDraft(undefined);
    else setDraft({ revision: draft?.revision ?? deck.revision, id: draft?.id ?? slide.id, base: draft?.base ?? slide.content, content });
  };
  return { slide, index, select, draft, isStale, edit, discard: () => setDraft(undefined) };
}

function DraftActions({ ui, state, action, save }: {
  state: ReturnType<typeof useSlideDraft>; action: ReturnType<typeof useDeckAction>; save: () => void;
} & { ui: DocumentsUi }) {
  const { useT } = ui;
  const t = useT();
  if (!state.draft) return <p role="status" className="jini-office-slide-hint">{t('Saved')}</p>;
  const { isStale, discard } = state;
  return <>
    {/* Export reads the saved revision. Keep the reason visible even when disabled buttons cannot receive focus. */}
    {!isStale && !action.pending && <p role="status" className="jini-office-slide-hint">{t('Export is unavailable while you have unsaved edits. Choose Save slide to export your changes.')}</p>}
    {isStale && <p role="status" className="jini-office-slide-conflict">{t('The saved deck changed. Your draft is still visible. Copy any edits you want to keep before loading the latest slide.')}</p>}
    <div className="jini-office-slide-actions">
      <button type="button" className="jini-office-button is-primary" onClick={save} disabled={action.pending || isStale}>{t('Save slide')}</button>
      <button type="button" className="jini-office-button" disabled={action.pending} onClick={() => { discard(); action.clear(); }}>
        {isStale ? t('Load latest slide') : t('Discard edits')}
      </button>
    </div>
  </>;
}

function useEditControls(deck: SlideDeck, write: Write) {
  const state = useSlideDraft(deck);
  const action = useDeckAction();
  const target = { id: deck.id, revision: deck.revision };
  const editSlides = (operation: FilmstripEdit) => action.run(async () => {
    const slideId = state.slide.id;
    if (operation === 'add') {
      const updated = await write({ type: 'add_slide', ...target, slide: blankSlide(isHtmlDeck(deck) ? 'html' : 'bullets'), afterSlideId: slideId });
      state.select(updated.slides[state.index + 1]!.id);
    } else if (operation === 'duplicate') {
      const updated = await write({ type: 'duplicate_slide', ...target, slideId });
      state.select(updated.slides[state.index + 1]!.id);
    } else if (operation === 'remove') {
      const updated = await write({ type: 'remove_slide', ...target, slideId });
      state.select(updated.slides[Math.min(state.index, updated.slides.length - 1)]!.id);
    } else await write({ type: 'move_slide', ...target, slideId, direction: operation });
  });
  const save = () => action.run(async () => {
    if (!state.draft || state.isStale) return;
    const parsed = slideContent.safeParse(state.draft.content);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new Error(`${issue?.path.join('.') ?? 'Slide'} · ${issue?.message ?? 'Check the slide fields.'}`);
    }
    await write({ type: 'update_slide', id: deck.id, revision: state.draft.revision, slideId: state.draft.id, patch: parsed.data });
    state.discard();
  });
  return { state, action, editSlides, save };
}

type Presentation = ReturnType<typeof presentationFromHash>;

function isSlideImage(file: File) {
  return file.type.startsWith('image/') || /\.(png|jpe?g|gif|webp)$/iu.test(file.name);
}

function useSlideDrop({ ui, state, action, deck, library, write }: {
  ui: DocumentsUi; state: ReturnType<typeof useSlideDraft>; action: ReturnType<typeof useDeckAction>;
  deck: SlideDeck; library: OfficeBridge['library']; write: Write;
}) {
  const { useFileDrop, dropLibraryFiles } = ui;
  return useFileDrop((files) => void action.run(async () => {
    if (state.draft) throw new Error('Save or review your changes before dropping files here.');
    const image = files.find(isSlideImage);
    if (!image) throw new Error('Drop an image to add a slide');
    const imported = await dropLibraryFiles(library!, [image]);
    const id = imported.ids?.[0];
    if (!id) throw new Error(imported.failed[0]?.message ?? 'Could not import this file.');
    const updated = await write({ type: 'add_slide', id: deck.id, revision: deck.revision, afterSlideId: state.slide.id,
      slide: { layout: 'image', title: image.name.slice(0, 120), notes: '', image: { reference: `LIB:${id}`, alt: image.name.slice(0, 200) } } });
    state.select(updated.slides[state.index + 1]!.id);
  }), !library || action.pending);
}

function visibleSlideContent({ draft, slide }: ReturnType<typeof useSlideDraft>) {
  return draft?.content ?? slide.content;
}

function DeckActionError({ action, t }: { action: ReturnType<typeof useDeckAction>; t: ReturnType<DocumentsUi['useT']> }) {
  // An expired export chunk needs a fresh page even after the auto-reload window was claimed.
  if (action.chunkFailed) return <div className="jini-kit-error" role="alert">
    <p className="jini-kit-error-text">{staleChunkTitle(undefined, typeof document === 'undefined' ? undefined : document)}</p>
    <p>{t(STALE_CHUNK_MESSAGE)}</p>
    <button type="button" className="jini-kit-error-retry" onClick={() => reloadCurrentTab(window)}>{t('Reload')}</button>
  </div>;
  return action.error && <p className="jini-office-slide-error" role="alert">{t(action.error)}</p>;
}

function DeckWorkspace({ ui, useSlideDropHook = useSlideDrop, useEditControlsHook = useEditControls, deck, bridge, write, presentation, onRequestDelete }: { deck: SlideDeck; bridge: OfficeBridge; write: Write; presentation: Presentation } & { ui: DocumentsUi; useEditControlsHook?: typeof useEditControls; useSlideDropHook?: typeof useSlideDrop } & Pick<DeckDeleteControls, 'onRequestDelete'>) {
  const { useT, invoke, FileDropHint, pageEntity } = ui;
  const t = useT();
  const { state, action, editSlides, save } = useEditControlsHook(deck, write);
  const present = (slideId: string, mode: 'presenter' | 'audience') => action.run(async () => {
    const { route } = await invoke('deck.present', { id: deck.id, revision: deck.revision, slideId, mode });
    location.hash = route;
  });
  const content = visibleSlideContent(state);
  const disabled = action.pending || Boolean(state.draft);
  const library = bridge.library;
  const drop = useSlideDropHook({ ui, state, action, deck, library, write });
  return <section className="jini-office-slides-editor" {...drop.handlers}>
    <DeckToolbar ui={ui} deck={deck} slideId={state.slide.id} disabled={disabled} bridge={bridge.decks} action={action} write={write}
      deleteDeck={bridge.deleteDeck} onRequestDelete={onRequestDelete} present={() => void present(state.slide.id, 'presenter')} />
    {library && <FileDropHint label={t('Drop an image to add a slide')} over={drop.over} busy={action.pending && drop.over} />}
    <DeckActionError action={action} t={t} />
    {action.pending && <p className="jini-office-slide-error" role="status">{t('Working…')}</p>}
    <div className="jini-office-slide-workspace">
      <Filmstrip ui={ui} deck={deck} bridge={bridge.decks} index={state.index} select={state.select} edit={(operation) => void editSlides(operation)} disabled={disabled} />
      <div className="jini-office-slide-stage" {...pageEntity({ kind: 'slide', id: state.slide.id,
        parentId: deck.id, page: state.index + 1, revision: deck.revision, title: state.slide.content.title,
      }, !presentation)} role="region" aria-label={t('Slide canvas')}>
        <SlidePreview ui={ui} bridge={bridge.decks} content={content} theme={deck.theme} deck={deck} index={state.index} />
        <p className="jini-office-slide-stage-caption">{t('Slide')} {state.index + 1} {t('of')} {deck.slides.length}</p>
      </div>
      <div className="jini-office-slide-properties">
        <SlideInspector ui={ui} content={content} bridge={bridge} update={state.edit} disabled={action.pending} />
        <DraftActions ui={ui} state={state} action={action} save={() => void save()} />
      </div>
    </div>
    {presentation && <Presenter ui={ui} deck={deck} bridge={bridge.decks}
      startIndex={Math.max(0, deck.slides.findIndex(({ id }) => id === presentation.slideId))}
      audience={presentation.mode === 'audience'} onMode={(slideId, mode) => void present(slideId, mode)}
      onClose={() => { location.hash = slidesHash(deck.slug ?? deck.id); }} />}
  </section>;
}

export function DeckEditor({ ui, useDeckHook = useDeck, id, bridge, presentation, onRequestDelete }: { id: string; bridge: OfficeBridge; presentation: Presentation } & { ui: DocumentsUi; useDeckHook?: typeof useDeck } & Pick<DeckDeleteControls, 'onRequestDelete'>) {
  const { useT } = ui;
  const t = useT();
  const { deck, error, setWritten } = useDeckHook(ui, bridge.decks, id, 'open');
  const write: Write = async (request) => {
    const updated = await ui.editDeck(request);
    setWritten(updated);
    return updated;
  };
  return <>
    {error && <p role="alert">{error} <a href={slidesHash()}>{t('All decks')}</a></p>}
    {deck ? <DeckWorkspace ui={ui} deck={deck} bridge={bridge} write={write} presentation={presentation} onRequestDelete={onRequestDelete} />
      : !error && <p role="status">{t('Opening deck…')}</p>}
  </>;
}
