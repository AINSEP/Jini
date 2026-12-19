import type { ComponentType, ReactNode, Ref } from 'react';
import type { CanvasBoardItem, CanvasDrawingElement, CanvasScreen, CanvasSnapshot, CanvasVectorPath } from '../contracts.js';
import type { CanvasMeasurementLine, CanvasSnapPort } from '../guides/ports.js';
import type { BoardStorePort } from '../ports.js';

export type BoardMode = 'editable' | 'read-only' | 'ai-driven';
export interface BoardSceneElement {
  readonly id: string;
  readonly kind: 'screen' | CanvasBoardItem['kind'] | 'drawing';
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly text?: string;
  readonly assetRef?: string;
  readonly path?: CanvasVectorPath;
  readonly fill?: string;
  readonly stroke?: string;
  readonly drawing?: CanvasDrawingElement;
}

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
  /** True only while translating the selection. Clear on release or cancellation. */
  readonly dragging?: boolean;
  readonly viewport: BoardViewport;
}

export type BoardZoom = 'in' | 'out' | { readonly to: number };

export interface BoardSceneController {
  zoom?(action: BoardZoom): void;
  refresh?(): void;
  /** Apply projections without adding entries to the local undo stack. */

  /** Apply projections without an undo entry. A snap belongs to the ongoing drag. */
  replaceScene(required: { readonly scene: readonly BoardSceneElement[]; readonly dragging?: boolean }): void;
  fit(required: { readonly scene: readonly BoardSceneElement[] }): void;
}

export interface BoardScenePort {
  readonly Surface: ComponentType<{
    readonly boardId: string;
    readonly initialScene: readonly BoardSceneElement[];
    readonly mode: BoardMode;
    readonly onConnect: (controller: BoardSceneController | null) => void;
    readonly onChange: (change: BoardSceneChange) => void;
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
  resolveDocument(required: { readonly screen: CanvasScreen; readonly board: CanvasSnapshot }): string;
  renderScreen?(required: { readonly screen: CanvasScreen; readonly element: BoardSceneElement; readonly board: CanvasSnapshot }): ReactNode;
  /** Render a host-owned image or vector item; vector items carry their SVG path, fill and stroke. */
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
  /** Opt into drag snapping, smart guides and custom measurement labels. */
  readonly snap?: CanvasSnapPort;
  /** Explicit measurement lines drawn over every screen frame. */
  readonly measurements?: readonly CanvasMeasurementLine[];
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
