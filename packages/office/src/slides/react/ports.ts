import type { ComponentPropsWithRef, ComponentType, DragEvent, ReactNode } from 'react';
import type { z } from 'zod';
import type { DeckDeleteControls } from './deck-delete.js';
import type { ChartData, ChartSource, DecksBridge, DeckEditRequest, DeckImportResult, DeckExportFormat, SlideDeck, deckCapture, deckMarkupSave, deckPresent } from '../../slides.js';

export type Translate = (text: string, values?: Record<string, string | number>) => string;
export type LibraryItem = { id: string; name: string };
export type LibraryPage = { items: LibraryItem[]; more?: boolean };
export type LibraryImport = { ids?: string[]; failed: { message: string }[] };
export type LibraryBridge = { request(input: { type: 'list'; filter: { kinds?: string[]; query: string; limit: number; offset?: number } }): Promise<LibraryPage> };
export type WorkbookPickerPorts = { library?: LibraryBridge; sheets?: { request(input: { type: 'list'; format: 'csv' | 'xlsx'; query: string; offset: number }): Promise<LibraryPage> } };
export type LeaveSavePort = {
  /**
   * Receives the save of a draft that was still open when its editor closed. It rejects with the
   * original error, or after ten seconds with the code `OFFICE_SAVE_TIMEOUT`. `SlidesPage` shows
   * the failure itself when the host leaves this out.
   */
  onLeaveSave?(saving: Promise<void>, file: { id: string; title: string }): void;
  /**
   * Registers the open deck so a host can save it before its window closes, and returns a function
   * that removes it. `version` changes with each edit, and `save` settles when the save has ended.
   */
  guardClose?(guard: { unsaved(): boolean; version(): unknown; save(): Promise<unknown> }): () => void;
};
export type OfficeBridge = WorkbookPickerPorts & LeaveSavePort & { decks: DecksBridge; importPresentation?(file: File): Promise<DeckImportResult> } & Pick<DeckDeleteControls, 'deleteDeck'>;
export const libraryReference = ({ id }: LibraryItem): `LIB:${string}` => `LIB:${id}`;
export const libraryFileHref = (id: string) => `#/files/${encodeURIComponent(id)}`;

type Actions = {
  'deck.open': [{ id: string }, SlideDeck];
  'deck.present': [z.input<typeof deckPresent>, { route: string }];
  'deck.capture': [z.input<typeof deckCapture>, { dataUrl: string; width: number; height: number }];
  'deck.save_markup': [z.input<typeof deckMarkupSave>, unknown];
};
type ButtonProps = Omit<ComponentPropsWithRef<'button'>, 'type' | 'title' | 'aria-label'> & { label: string; icon: string };
export type SlideAssetReader = { image(reference: string): Promise<Uint8Array>; chart(source: ChartSource): Promise<ChartData> };
export interface SlideExportControls {
  maxExportBytes?: number;
  exportDeck(input: { id: string; revision: number; format: DeckExportFormat; slideId?: string | undefined }): Promise<SlideDeck | { name: string; bytes: Uint8Array }>;
  renderStructured?(assets: SlideAssetReader, deck: SlideDeck, format: DeckExportFormat, slideId?: string): Promise<Blob>;
  deliverDownload(blob: Blob, name: string): void;
  slideAssets: SlideAssetReader;
}
export interface AnnotationSubmitDetail { file?: File | null | undefined; note: string }
export interface AnnotationCanvasPort {
  captureSnapshot(): Promise<{ dataUrl: string; w: number; h: number }>;
  captureFrameRect(): DOMRect | null;
  onSubmit(detail: AnnotationSubmitDetail): Promise<{ ok: boolean; message?: string }>;
}
/** A vertical list whose items can be dragged into a new order. */
export interface SlideSorterProps {
  label: string;
  disabled: boolean;
  /** In the order to show. */
  items: { id: string; label: string }[];
  /** A committed move: the item and its new 1-based position. */
  onMove(id: string, position: number): void;
  renderItem(id: string): ReactNode;
  /** A copy of the thumbnail to show under the pointer while dragging: no controls, no page data. */
  renderPreview?(id: string): ReactNode;
  translate: Translate;
}
export interface DocumentsUi extends SlideExportControls {
  /** Adds drag to reorder to the filmstrip. Without it the slides are a plain list. */
  SlideSorter?: ComponentType<SlideSorterProps>;
  AnnotationCanvas?: ComponentType<{
    active: boolean; port: AnnotationCanvasPort; toolbarHost: HTMLElement | null;
    onActiveChange(active: boolean): void; children: ReactNode;
  }>;
  createDeck(title: string): Promise<SlideDeck>;
  /** Open a deck in the host file frame. Standalone pages follow the deck link. */
  openDeck?(ref: string, title: string): void;
  editDeck(request: DeckEditRequest): Promise<SlideDeck>;
  invoke<Key extends keyof Actions>(key: Key, input: Actions[Key][0]): Promise<Actions[Key][1]>;
  useT(): Translate;
  useFormats(): { t: Translate; locale: string; number(value: number): string };
  usePageHash(): string;
  useFullscreen?(): { fullscreen: boolean; toggle(): void };
  useLibraryAction(): { run(input: { work: () => Promise<string | void> }): Promise<void>; status: string; error: string; busy: boolean };
  useLibraryQuery<T>(input: { bridge: LibraryBridge; read: () => Promise<T> }): { data?: T; error?: string } | undefined;
  useFileDrop(receive: (files: File[]) => void, disabled?: boolean): { over: boolean; handlers: {
    onDragOverCapture?(event: DragEvent): void; onDragLeaveCapture?(event: DragEvent): void; onDropCapture?(event: DragEvent): void } };
  pageEntity(entity: { kind: string; id: string; parentId?: string; page?: number; revision: number; title: string }, selected?: boolean): Record<string, string | undefined>;
  composeForAssistant(text: string): void;
  importMessage(result: LibraryImport, t: Translate, locale: string): string;
  dropLibraryFiles(library: LibraryBridge, files: File[]): Promise<LibraryImport>;
  IconButton: ComponentType<ButtonProps>;
  Glyph: ComponentType<{ name: string; size?: number; className?: string }>;
  DialogX: ComponentType<{ onClose(): void; disabled?: boolean; label?: string }>;
  FileDropHint: ComponentType<{ label: string; over?: boolean; busy?: boolean }>;
  PageHeading: ComponentType<{ title: string; actions?: ReactNode }>;
  EmptyState: ComponentType<{ title: string; hint?: string }>;
}

/** A side or corner of a box, named by compass point. */
export type SlideBoxEdge = 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'nw';

export type SlideBoxGestureHandlers = {
  start(): void;
  /** `dx` and `dy` are pointer pixels since the start, here and in `resize`. */
  move(dx: number, dy: number): void;
  resize(edge: SlideBoxEdge, dx: number, dy: number): void;
  end(): void;
};

/**
 * Reports drags on a selected box. Elements inside `selection` marked `data-jini-move` move it, and those marked
 * `data-jini-resize="<edge>"` resize it. Passing one to the editor is what turns moving and resizing on.
 */
export type SlideBoxGestures = (selection: HTMLElement, handlers: SlideBoxGestureHandlers) => { dispose(): void };
