import { Children, Fragment, isValidElement, useLayoutEffect, useState, type ReactNode } from 'react';
import { slidesHash, type DeckEditRequest, type presentationFromHash, type SlideDeck } from '../../slides.js';
import { deckIdFromHash } from '../routes.js';
import type { DeckDeleteControls } from './deck-delete.js';
import { DeckFilmstrip } from './DeckFilmstrip.js';
import { DeckInspector } from './DeckInspector.js';
import { DeckNotices } from './DeckNotices.js';
import { DeckStage } from './DeckStage.js';
import { DeckStatus } from './DeckStatus.js';
import { DeckTitleDialog } from './DeckTitleDialog.js';
import { DeckToolbar } from './DeckToolbar.js';
import { useEditorFullscreen } from './fullscreen.js';
import { DeckStyleForm, SlideMarkupDialog } from './HtmlDeckTools.js';
import { useDeck } from './live-decks.js';
import type { DocumentsUi, OfficeBridge, SlideBoxGestures } from './ports.js';
import { Presenter } from './Presenter.js';
import { presentDeck, useDeckController } from './useDeckController.js';
import { DeckContext, type DeckInternals } from './useDeckEditor.js';
import { useDetailsPanel } from './useDetailsPanel.js';
import { useSlideDrop } from './useSlideDrop.js';

export type { OfficeBridge } from './ports.js';

type EditorProps = Pick<DeckDeleteControls, 'onRequestDelete'> & {
  ui: DocumentsUi; id: string; bridge: OfficeBridge;
  /** Only the routed page owns the browser address. */
  routeHash?: string | undefined;
  /** The presenter route from `presentationFromHash`, when the address asks for one. */
  presentation?: ReturnType<typeof presentationFromHash> | undefined;
  /** The host's arrangement of the editor parts. Omit it for the default layout. */
  children?: ReactNode;
  /** Heading level for the deck title when embedded under a host heading. Defaults to 1. */
  headingLevel?: 1 | 2 | 3 | 4 | 5 | 6 | undefined;
  /** Opt-in: moving and resizing boxes on HTML slides, such as `interactBoxGestures` from `./slides/interact`. */
  boxGestures?: SlideBoxGestures | undefined;
  useDeckHook?: typeof useDeck;
};

type SessionProps = Omit<EditorProps, 'id' | 'useDeckHook'> & {
  deck: SlideDeck; write: (request: DeckEditRequest) => Promise<SlideDeck>;
  useDeckControllerHook?: typeof useDeckController; useSlideDropHook?: typeof useSlideDrop;
  useEditorFullscreenHook?: typeof useEditorFullscreen; useDetailsPanelHook?: typeof useDetailsPanel;
};

const defaultLayout = <>
  <DeckToolbar />
  <div className="jini-office-slide-workspace">
    <DeckFilmstrip />
    <DeckStage />
    <DeckInspector><DeckStatus /></DeckInspector>
  </div>
</>;

/** Keeps the drop hint and errors under a leading toolbar, and on top of any other arrangement. */
function withNotices(layout: ReactNode, notices: ReactNode) {
  const parts = Children.toArray(isValidElement<{ children?: ReactNode }>(layout) && layout.type === Fragment ? layout.props.children : layout);
  const lead = isValidElement(parts[0]) && parts[0].type === DeckToolbar ? 1 : 0;
  return <>{parts.slice(0, lead)}{notices}{parts.slice(lead)}</>;
}

/** The panel works with the default layout and with host-arranged editor parts. */
function DeckForms({ ui, deck, write, controller }: Pick<SessionProps, 'ui' | 'deck' | 'write'> & { controller: ReturnType<typeof useDeckController> }) {
  const { renaming, tool } = controller;
  return <div className="jini-office-slide-side-forms">
    {renaming !== undefined && <DeckTitleDialog ui={ui} title={deck.title} onClose={controller.closeRename}
      onSave={async (title) => { await write({ type: 'rename', id: deck.id, revision: renaming, title }); }} />}
    {tool === 'style' && <DeckStyleForm ui={ui} deck={deck} write={write} onClose={controller.closeTool} />}
  </div>;
}

/** Dialogs and the presenter live outside the layout, so every arrangement has them. */
function DeckOverlays({ ui, deck, bridge, presentation, controller }: Pick<SessionProps, 'ui' | 'deck' | 'bridge' | 'presentation'> & {
  controller: ReturnType<typeof useDeckController>;
}) {
  const { tool, run } = controller;
  return <>
    {tool === 'markup' && <SlideMarkupDialog ui={ui} deck={deck} bridge={bridge.decks}
      slideId={controller.editor.slide.id} onClose={controller.closeTool} />}
    {presentation && <Presenter ui={ui} deck={deck} bridge={bridge.decks}
      startIndex={Math.max(0, deck.slides.findIndex(({ id }) => id === presentation.slideId))}
      audience={presentation.mode === 'audience'} onMode={(slideId, mode) => void run(() => presentDeck({ ui, deck }, slideId, mode))}
      onClose={() => { location.hash = slidesHash(deck.slug ?? deck.id); }} />}
  </>;
}

function DeckContent({ ui, deck, write, controller, children, notices }: Pick<SessionProps, 'ui' | 'deck' | 'write' | 'children'> & {
  controller: ReturnType<typeof useDeckController>; notices: ReactNode;
}) {
  const panels = controller.renaming !== undefined || controller.tool === 'style';
  return <div className="jini-office-slide-session" data-forms={panels || undefined}>
    <div className="jini-office-slide-session-content">{withNotices(children === undefined ? defaultLayout : children, notices)}</div>
    {panels && <DeckForms ui={ui} deck={deck} write={write} controller={controller} />}
  </div>;
}

/** The state the stylesheet reads from the editor's root element. */
function editorState(fullscreen: boolean, fallback: unknown, details: ReturnType<typeof useDetailsPanel>) {
  const panel = details.shown ? 'open' : 'closed';
  return {
    'data-fullscreen': fullscreen ? 'true' : undefined,
    'data-fullscreen-fallback': fullscreen && fallback ? '' : undefined,
    'data-details': details.toggleable ? panel : undefined,
    'data-narrow': details.narrow ? '' : undefined,
  };
}

function DeckSession({ ui, deck, bridge, write, presentation, onRequestDelete, children, headingLevel, boxGestures, useDeckControllerHook = useDeckController,
  useSlideDropHook = useSlideDrop, useEditorFullscreenHook = ui.useFullscreen ?? useEditorFullscreen,
  useDetailsPanelHook = useDetailsPanel }: SessionProps) {
  // The slides root also holds the drag preview, so it goes full screen when there is one around the editor.
  const { fullscreen, toggle, fallback } = useEditorFullscreenHook(() => root.current
    && (root.current.closest('.jini-office-slides-root') ?? root.current));
  const controller = useDeckControllerHook({ ui, deck, bridge, write, onRequestDelete, fullscreen, toggleFullscreen: toggle });
  const { editor, action, state, run, root, openTool } = controller;
  const { library } = bridge;
  const [filmstrip, setFilmstrip] = useState(true);
  const [zoom, setZoom] = useState(0);
  const details = useDetailsPanelHook(root, Boolean(editor.draft));
  const drop = useSlideDropHook({ ui, state, action, deck, library, write, run });
  const internals: DeckInternals = {
    ui, bridge, write, run, openTool, onRequestDelete, deleteDeck: bridge.deleteDeck, presenting: Boolean(presentation), headingLevel, details, boxGestures,
    view: { filmstrip, setFilmstrip, zoom, setZoom },
  };
  const notices = <DeckNotices ui={ui} action={action} droppable={Boolean(library)} over={drop.over} />;
  return <DeckContext.Provider value={{ editor, internals }}>
    <section className="jini-office-slides-editor" ref={root} tabIndex={-1} data-filmstrip-hidden={!filmstrip || undefined} {...editorState(fullscreen, fallback, details)}
      {...drop.handlers}>
      <DeckContent ui={ui} deck={deck} write={write} controller={controller} notices={notices}>{children}</DeckContent>
      <DeckOverlays ui={ui} deck={deck} bridge={bridge} presentation={presentation} controller={controller} />
    </section>
  </DeckContext.Provider>;
}

function replaceLegacyDeckAddress(hash: string | undefined, deck: SlideDeck | undefined) {
  // Ignore embeds and reads that finished after the user navigated elsewhere.
  if (hash === undefined || hash !== window.location.hash || !deck?.slug) return;
  const address = deckIdFromHash(hash);
  // Only replace an old ID or alias after the authorized deck read resolved it.
  if (address === undefined || address === deck.slug) return;
  const canonical = hash.replace(/^(#\/?slides\/)[^/?]+/u, (_match, prefix: string) => prefix + deck.slug);
  // Keep the active editor mounted and preserve the presentation suffix and current history entry.
  window.history.replaceState(window.history.state, '', canonical);
}

function OpenDeck({ useDeckHook = useDeck, id, routeHash, ...props }: EditorProps) {
  const { ui, bridge } = props;
  const { useT } = ui;
  const t = useT();
  const { deck, error, setWritten } = useDeckHook(ui, bridge.decks, id, 'open');
  useLayoutEffect(() => replaceLegacyDeckAddress(routeHash, deck), [routeHash, deck]);
  const write = async (request: DeckEditRequest) => {
    const updated = await ui.editDeck(request);
    setWritten(updated);
    return updated;
  };
  return <>
    {error && <p role="alert">{error} <a href={slidesHash()}>{t('All decks')}</a></p>}
    {deck ? <DeckSession {...props} deck={deck} write={write} />
      : !error && <p role="status">{t('Opening deck…')}</p>}
  </>;
}

export function DeckEditor(props: EditorProps) {
  // A different deck gets a new controller: no draft, selection or dialog carries over.
  return <OpenDeck key={props.id} {...props} />;
}
