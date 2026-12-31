import { createContext, useContext } from 'react';
import type { DeckEditRequest, DeckTheme, SlideContent, SlideDeck, SlideLayout } from '../../slides.js';
import type { DeckActionId } from './deck-actions.js';
import type { DeckDeleteControls } from './deck-delete.js';
import type { DocumentsUi, OfficeBridge, SlideBoxGestures, Translate } from './ports.js';
import type { SlideStep } from './slide-writer.js';
import type { DetailsPanel } from './useDetailsPanel.js';

export interface DeckEditorApi {
  /** The saved deck at its latest revision. */
  deck: SlideDeck;
  /** The selected slide as saved. */
  slide: SlideDeck['slides'][number];
  slideIndex: number;
  /** What to draw for the selected slide: the draft when there is one, otherwise the saved content. */
  content: SlideContent;
  /** Unsaved edits. `stale` means the saved deck changed underneath them and they cannot be saved. */
  draft: { content: SlideContent; stale: boolean } | undefined;
  pending: boolean;
  /** The last failed action's message, or `''`. The editor already displays it. */
  error: string;
  fullscreen: boolean;
  /** Ignored while an action is pending or a draft is open. */
  selectSlide(slideId: string): void;
  /** Moves a slide to a 1-based position and selects it. Ignored while pending, with a draft, or in place. */
  moveSlideTo(slideId: string, position: number): Promise<void>;
  /** Starts or changes the draft. Ignored while an action is pending. */
  /** `step` groups the change for Undo; without it, changes to the same text undo together. */
  editSlide(content: SlideContent, step?: SlideStep): void;
  /**
   * Puts the draft in another layout. What the slide held in that layout earlier in this session comes back,
   * otherwise it starts blank. The title and speaker notes stay.
   */
  changeLayout(layout: SlideLayout): void;
  saveSlide(): Promise<void>;
  discardDraft(): void;
  setTheme(theme: DeckTheme): Promise<void>;
  /** Whether an action would do anything right now. With a draft open, `undo` takes back its edits. */
  canRun(id: DeckActionId): boolean;
  /** Each action checks `canRun` when called, so a custom control cannot bypass it. */
  actions: Record<DeckActionId, () => Promise<void>>;
}

export type DeckTool = 'style' | 'markup';

/** What the built-in parts need beyond the public editor API. */
export interface DeckInternals extends Pick<DeckDeleteControls, 'deleteDeck' | 'onRequestDelete'> {
  ui: DocumentsUi;
  bridge: OfficeBridge;
  /** True while the presenter covers the editor. */
  presenting: boolean;
  headingLevel?: 1 | 2 | 3 | 4 | 5 | 6 | undefined;
  write(request: DeckEditRequest): Promise<SlideDeck>;
  run(work: () => Promise<unknown>): Promise<void>;
  openTool(tool: DeckTool): void;
  details: DetailsPanel;
  boxGestures?: SlideBoxGestures | undefined;
  view: {
    filmstrip: boolean;
    setFilmstrip(shown: boolean): void;
    zoom: number;
    setZoom(percent: number): void;
  };
}

export const DeckContext = createContext<{ editor: DeckEditorApi; internals: DeckInternals } | undefined>(undefined);

function useDeckContext() {
  const value = useContext(DeckContext);
  if (!value) throw new Error('useDeckEditor() must be called inside <DeckEditor>, for example in one of its children.');
  return value;
}

/** The open deck's state and actions, for any component rendered inside `<DeckEditor>`. */
export function useDeckEditor(): DeckEditorApi {
  return useDeckContext().editor;
}

export function useDeckInternals(): DeckInternals & { t: Translate } {
  const { internals } = useDeckContext();
  const { useT } = internals.ui;
  return { ...internals, t: useT() };
}
