import type { ScreenAssets } from '../offline-assets.js';
import type { ComponentType, ReactNode, Ref } from 'react';
import type { CanvasBoardItem, CanvasDrawingElement, CanvasScreen, CanvasSnapshot, CanvasVectorItem } from '../contracts.js';
import type { BoardStorePort } from '../ports.js';
import type { CanvasSnapPort } from './snap.js';

export type BoardMode = 'editable' | 'read-only' | 'ai-driven';
interface BoardSceneFrame {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly text?: string;
  readonly assetRef?: string;
  readonly drawing?: CanvasDrawingElement;
}

export type BoardSceneElement = BoardSceneFrame & (
  | { readonly kind: 'screen' | Exclude<CanvasBoardItem['kind'], 'vector'> | 'drawing' }
  | Pick<CanvasVectorItem, 'kind' | 'path' | 'fill' | 'stroke'>
);

export interface BoardViewport {
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
}

export interface BoardPlacement {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly zoom: number;
}

export interface BoardSceneChange {
  readonly scene: readonly BoardSceneElement[];
  readonly selectedIds: readonly string[];
  readonly viewport: BoardViewport;
}

export type BoardZoom = 'in' | 'out' | { readonly to: number };

export interface BoardSceneController {
  zoom?(action: BoardZoom): void;
  refresh?(): void;
  /** Apply projections without adding entries to the local undo stack. */
  replaceScene(required: { readonly scene: readonly BoardSceneElement[] }): void;
  fit(required: { readonly scene: readonly BoardSceneElement[] }): void;
}

/** Proposed geometry for the whole selection, before a custom driver applies its drag. */
export interface BoardCardDrag {
  readonly kind: 'move' | 'resize' | 'draw';
  readonly elements: readonly BoardSceneElement[];
  readonly viewport: BoardViewport;
}

export interface BoardScenePort {
  /** Opt in only when the driver can apply a correction before moving a selection and native snapping is off. */
  readonly supportsDragAdjustment?: boolean;
  readonly Surface: ComponentType<{
    readonly boardId: string;
    readonly initialScene: readonly BoardSceneElement[];
    readonly mode: BoardMode;
    readonly onConnect: (controller: BoardSceneController | null) => void;
    readonly onChange: (change: BoardSceneChange) => void;
    /** Call once per proposed move, and with null on release or cancellation. */
    readonly adjustCardDrag?: (drag: BoardCardDrag | null) => { readonly x: number; readonly y: number };
    /** Observe native drag geometry for gap labels. Pass null when the drag ends. */
    readonly onCardDrag?: (drag: BoardCardDrag | null) => void;
    readonly renderItem: (element: BoardSceneElement) => ReactNode;
  }>;
}

export interface BoardMark {
  readonly id: string;
  readonly kind: 'box' | 'circle' | 'highlight' | 'arrow' | 'note';
  readonly x: number;
  readonly y: number;
  readonly width?: number;
  readonly height?: number;
  readonly text?: string;
  readonly color?: string;
}

export interface BoardDocumentPort {
  /** Resolve the host's assets and render a trusted offline document body or register a custom card. */
  assets?(required: { readonly screen: CanvasScreen; readonly board: CanvasSnapshot }): ScreenAssets;
  resolveDocument(required: { readonly screen: CanvasScreen; readonly board: CanvasSnapshot }): string;
  renderScreen?(required: { readonly screen: CanvasScreen; readonly element: BoardSceneElement; readonly board: CanvasSnapshot }): ReactNode;
  renderImage?(required: { readonly element: BoardSceneElement; readonly board: CanvasSnapshot }): ReactNode;
  marks?(required: { readonly screenId: string; readonly board: CanvasSnapshot }): readonly BoardMark[];
}

export interface BoardLayoutHandle {
  /** Settle pending edits before tearing down the host's board transport. False means a conflict. */
  flushLayout(): Promise<boolean>;
  fit(): void;
  zoom(action: BoardZoom): void;
  refresh(): void;
  /** Explicitly abandon a conflicting local draft and restore the latest snapshot. */
  discardConflict(): boolean;
}

export interface BoardCanvasProps {
  /** Optional math for drivers that support pre-drag adjustment. */
  readonly snap?: CanvasSnapPort;
  /** Show document-pixel rulers on the built-in screen cards. Defaults to false. */
  readonly showRulers?: boolean;
  /** Allow custom cards to handle pointer events. Offline document frames stay inert. */
  readonly interactiveCards?: boolean;
  /** Keep host-measured screen dimensions while allowing moves and drawing. */
  readonly fixedScreenSize?: boolean;
  /** Disable automatic fitting to keep a host-specified initial viewport. */
  readonly autoFit?: boolean;
  readonly renderLayoutConflict?: (options: { discardConflict(): boolean }) => ReactNode;
  readonly layoutRef?: Ref<BoardLayoutHandle>;
  readonly board: CanvasSnapshot;
  readonly mode: BoardMode;
  readonly store: BoardStorePort;
  readonly scene: BoardScenePort;
  readonly documents: BoardDocumentPort;
  readonly onSelection?: (ids: readonly string[]) => void;
  readonly onPlacement?: (placement: BoardPlacement) => void;
  readonly placeImage?: (required: {
    readonly file: File; readonly boardId: string; readonly expectedRevision: number; readonly x: number; readonly y: number;
  }) => void;
  readonly renderCopy?: (required: { readonly board: CanvasSnapshot; readonly selectedIds: readonly string[] }) => ReactNode;
  readonly renderThumbnail?: (required: { readonly board: CanvasSnapshot; readonly screenId: string }, optional?: { signal?: AbortSignal }) => Promise<string>;
  readonly onSaveFailure?: (failure: 'layout' | 'thumbnail' | 'read') => void;
  readonly className?: string;
}

export type { CanvasSnapAxis, CanvasSnapPort, CanvasSnapRequest, CanvasSnapResult } from './snap.js';
