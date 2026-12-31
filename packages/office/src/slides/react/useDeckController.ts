import { loadBrowserChunk } from '@jini-ai/core/stale-chunk';
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { blankSlide, deckTheme, isHtmlDeck, slideContent, type DeckEditRequest, type SlideDeck } from '../../slides.js';
import { deckActions, type DeckActionId } from './deck-actions.js';
import { deleteSavedDeck, type DeckDeleteControls } from './deck-delete.js';
import { useDeckAction, useSlideDraft } from './deck-state.js';
import type { ExportFormat } from './export.js';
import { limitSave } from '../../core/limit-save.js';
import { trackLeaveSave } from './live-decks.js';
import type { DocumentsUi, OfficeBridge } from './ports.js';
import type { DeckEditorApi, DeckTool } from './useDeckEditor.js';

export type DeckControllerInput = Pick<DeckDeleteControls, 'onRequestDelete'> & {
  ui: DocumentsUi; deck: SlideDeck; bridge: OfficeBridge; fullscreen: boolean; toggleFullscreen: () => void;
  write(request: DeckEditRequest): Promise<SlideDeck>;
};

type Snapshot = DeckControllerInput & {
  state: ReturnType<typeof useSlideDraft>; action: ReturnType<typeof useDeckAction>; dirty: boolean;
};
type Latest = { current: Snapshot };
type Run = (work: () => Promise<unknown>) => Promise<void>;

/** What each change needs from the saved deck, once nothing is left unsaved. */
function deckAllows({ deck, bridge, state }: Snapshot, id: DeckActionId) {
  if (id === 'moveUp') return state.index > 0;
  if (id === 'moveDown') return state.index < deck.slides.length - 1;
  if (id === 'removeSlide') return deck.slides.length > 1;
  return id !== 'deleteDeck' || Boolean(bridge.deleteDeck);
}

/** Reads live state, so a callback kept from an earlier render obeys the same rules as a fresh button. */
function actionAllowed(snapshot: Snapshot, id: DeckActionId) {
  const { deck, action, dirty } = snapshot;
  if (id === 'fullscreen') return true;
  if (action.pending || action.locked()) return false;
  // Unsaved edits can always be undone; everything else waits for them to be saved or discarded.
  if (id === 'undo') return dirty || deck.canUndo;
  return !dirty && deckAllows(snapshot, id);
}

async function editSlides({ deck, state, write }: Snapshot, operation: 'addSlide' | 'moveUp' | 'moveDown' | 'duplicateSlide' | 'removeSlide') {
  const target = { id: deck.id, revision: deck.revision };
  const slideId = state.slide.id;
  if (operation === 'moveUp' || operation === 'moveDown') {
    await write({ type: 'move_slide', ...target, slideId, direction: operation === 'moveUp' ? 'up' : 'down' });
    return;
  }
  if (operation === 'removeSlide') {
    const updated = await write({ type: 'remove_slide', ...target, slideId });
    state.select(updated.slides[Math.min(state.index, updated.slides.length - 1)]!.id);
    return;
  }
  const updated = await write(operation === 'addSlide'
    ? { type: 'add_slide', ...target, slide: blankSlide(isHtmlDeck(deck) ? 'html' : 'bullets'), afterSlideId: slideId }
    : { type: 'duplicate_slide', ...target, slideId });
  state.select(updated.slides[state.index + 1]!.id);
}

async function exportDeckAs({ ui, deck, state }: Snapshot, format: ExportFormat) {
  const slideId = format === 'png' ? state.slide.id : undefined;
  const { downloadDeck } = await loadBrowserChunk(() => import('./delivery.js'), window);
  await downloadDeck(ui, deck, format, slideId);
}

async function writeDraft({ deck, state, write }: Snapshot) {
  if (!state.draft) return;
  const parsed = slideContent.safeParse(state.draft.content);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(`${issue?.path.join('.') ?? 'Slide'} · ${issue?.message ?? 'Check the slide fields.'}`);
  }
  await write({ type: 'update_slide', id: deck.id, revision: state.draft.revision, slideId: state.draft.id, patch: parsed.data });
}

async function saveDraft(latest: Latest) {
  if (latest.current.state.isStale) return;
  await writeDraft(latest.current);
  const { state } = latest.current;
  state.discard();
  // The editor can close before the discard renders; that must not save the slide twice.
  latest.current.state = { ...state, draft: undefined };
}

/**
 * Closing the editor saves an open draft, or hands over the save already running. A stale draft is
 * still sent: its old revision makes the server refuse it, and that refusal is what the user sees.
 */
function saveOnLeave({ current }: Latest) {
  const { deck, state, action, bridge } = current;
  if (!state.draft) return;
  const saving = limitSave(action.inFlight() ?? writeDraft(current));
  trackLeaveSave(bridge.decks, saving);
  bridge.onLeaveSave?.(saving, { id: deck.id, title: deck.title });
}

/** A save for a closing window. A stale draft stays unsaved, so the host does not hold the window twice. */
function closeGuard(latest: Latest) {
  const draft = () => latest.current.state.draft;
  return {
    unsaved: () => Boolean(draft()),
    version: () => JSON.stringify(draft()?.content),
    save: () => {
      const { action } = latest.current;
      return action.inFlight() ?? action.run(() => saveDraft(latest));
    },
  };
}

export async function presentDeck({ ui, deck }: { ui: DocumentsUi; deck: SlideDeck }, slideId: string, mode: 'presenter' | 'audience') {
  const { invoke } = ui;
  const { route } = await invoke('deck.present', { id: deck.id, revision: deck.revision, slideId, mode });
  location.hash = route;
}

function createActions(latest: Latest, run: Run, rename: () => void): DeckEditorApi['actions'] {
  const guarded = (id: DeckActionId, work: (now: Snapshot) => Promise<unknown>) => async () => {
    const now = latest.current;
    if (actionAllowed(now, id)) await run(() => work(now));
  };
  const exporting = (id: DeckActionId) => guarded(id, (now) => exportDeckAs(now, deckActions[id].format!));
  const slides = (id: Parameters<typeof editSlides>[1]) => guarded(id, (now) => editSlides(now, id));
  return {
    addSlide: slides('addSlide'), moveUp: slides('moveUp'), moveDown: slides('moveDown'),
    duplicateSlide: slides('duplicateSlide'), removeSlide: slides('removeSlide'),
    // An unsaved slide takes back its own edits and writes nothing; a saved one undoes the deck's last change.
    undo: async (): Promise<void> => {
      const now = latest.current;
      if (!actionAllowed(now, 'undo')) return;
      if (!now.dirty) {
        await run(() => now.write({ type: 'undo', id: now.deck.id, revision: now.deck.revision }));
        return;
      }
      now.state.undo();
      now.action.clear();
    },
    exportPptx: exporting('exportPptx'), exportPdf: exporting('exportPdf'), exportPng: exporting('exportPng'),
    present: guarded('present', (now) => presentDeck(now, now.state.slide.id, 'presenter')),
    deleteDeck: guarded('deleteDeck', ({ deck, bridge, onRequestDelete }) =>
      deleteSavedDeck(deck, { deleteDeck: bridge.deleteDeck, onRequestDelete })),
    rename: async () => { if (actionAllowed(latest.current, 'rename')) rename(); },
    fullscreen: async () => latest.current.toggleFullscreen(),
  };
}

function createDraftControls(latest: Latest, run: Run): Pick<DeckEditorApi, 'selectSlide' | 'moveSlideTo' | 'editSlide' | 'changeLayout' | 'saveSlide' | 'discardDraft' | 'setTheme'> {
  const busy = () => latest.current.action.pending || latest.current.action.locked();
  const editSlide: DeckEditorApi['editSlide'] = (content, step) => {
    const { state } = latest.current;
    if (busy()) return;
    // Block other actions before the draft renders; an unchanged value may never re-render.
    if (JSON.stringify(content) !== JSON.stringify(state.slide.content)) latest.current.dirty = true;
    state.edit(content, step);
  };
  return {
    moveSlideTo: async (slideId, position) => {
      const { deck, state, write, dirty } = latest.current;
      const from = deck.slides.findIndex(({ id }) => id === slideId);
      if (busy() || dirty || from < 0 || position === from + 1 || !(position >= 1 && position <= deck.slides.length)) return;
      await run(async () => {
        await write({ type: 'move_to', id: deck.id, revision: deck.revision, slideId, position });
        state.select(slideId);
      });
    },
    selectSlide: (slideId) => { if (!busy() && !latest.current.dirty) latest.current.state.select(slideId); },
    editSlide,
    changeLayout: (layout) => editSlide(latest.current.state.inLayout(layout)),
    saveSlide: async () => {
      if (!busy()) await run(() => saveDraft(latest));
    },
    discardDraft: () => {
      if (busy()) return;
      latest.current.state.discard();
      latest.current.action.clear();
    },
    setTheme: async (theme) => {
      const { deck, write, dirty } = latest.current;
      if (busy() || dirty) return;
      await run(() => write({ type: 'apply_theme', id: deck.id, revision: deck.revision, theme: deckTheme.parse(theme) }));
    },
  };
}

/**
 * Disabling or removing the pressed button drops focus to the page body. After an action, put it
 * back, or on the current slide when that button can no longer take it.
 */
function useFocusReturn(root: RefObject<HTMLElement | null>, settled: number) {
  const origin = useRef<HTMLElement | undefined>(undefined);
  useEffect(() => {
    const pressed = origin.current;
    origin.current = undefined;
    if (!pressed) return;
    const { activeElement, body } = document;
    // Focus that moved somewhere else was moved on purpose.
    if (activeElement && activeElement !== body && activeElement !== pressed) return;
    if (pressed.isConnected && !pressed.matches(':disabled')) pressed.focus();
    else (root.current?.querySelector<HTMLElement>('[aria-current="step"]') ?? root.current)?.focus();
  }, [root, settled]);
  return () => {
    const active = document.activeElement as HTMLElement | null;
    if (active && root.current?.contains(active)) origin.current = active;
  };
}

/** One controller per open deck: every state change and side effect of the editor. */
export function useDeckController(input: DeckControllerInput, {
  useDeckActionHook = useDeckAction, useSlideDraftHook = useSlideDraft,
}: { useDeckActionHook?: typeof useDeckAction; useSlideDraftHook?: typeof useSlideDraft } = {}) {
  const root = useRef<HTMLElement>(null);
  const state = useSlideDraftHook(input.deck);
  const action = useDeckActionHook();
  const [renaming, setRenaming] = useState<number>();
  const [tool, setTool] = useState<DeckTool>();
  const rememberFocus = useFocusReturn(root, action.settled);
  const snapshot: Snapshot = { ...input, state, action, dirty: Boolean(state.draft) };
  const latest = useRef(snapshot);
  latest.current = snapshot;
  // A layout effect, because it still runs while the page is being taken down.
  useLayoutEffect(() => {
    const unguard = latest.current.bridge.guardClose?.(closeGuard(latest));
    return () => { unguard?.(); saveOnLeave(latest); };
  }, []);
  const run: Run = (work) => {
    rememberFocus();
    return action.run(work);
  };
  const editor: DeckEditorApi = {
    deck: input.deck, slide: state.slide, slideIndex: state.index,
    content: state.draft?.content ?? state.slide.content,
    draft: state.draft && { content: state.draft.content, stale: state.isStale },
    pending: action.pending, error: action.error, fullscreen: input.fullscreen,
    ...createDraftControls(latest, run),
    canRun: (id) => actionAllowed(latest.current, id),
    actions: createActions(latest, run, () => { setTool(undefined); setRenaming(latest.current.deck.revision); }),
  };
  return {
    editor, action, state, root, run, tool, renaming,
    // One side panel at a time, so Escape and focus have one place to act on.
    openTool: (next: DeckTool) => { if (next === 'style') setRenaming(undefined); setTool(next); },
    closeTool: () => setTool(undefined), closeRename: () => setRenaming(undefined),
  };
}
