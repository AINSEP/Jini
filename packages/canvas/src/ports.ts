import type { Principal, RunRef, ToolExecutionContext, ToolPolicy } from '@jini-ai/core';
import type {
  CanvasCheckpoint, CanvasComputedInspection, CanvasDrawingElement, CanvasLayoutMeasurement, CanvasMarkupGeometry, CanvasMime, CanvasSnapshot,
  CanvasTurnStatus,
} from './contracts.js';

import type { BoardArrangement } from './commands/board.js';
import type { CanvasPathOpsPort } from './vector/ports.js';

export type CanvasSignal = ToolExecutionContext['signal'];

export interface CanvasTurn {
  readonly boardId: string;
  readonly principal: Principal;
  readonly run: RunRef;
}

export interface CanvasCommit extends CanvasTurn {
  readonly expectedRevision: number;
  readonly next: CanvasSnapshot;
  /** Restore has its own checkpoint even if a host performs it within the same turn. */
  readonly restoreExecutionId?: string;
}

export interface CanvasStore {
  read(required: { readonly boardId: string }): Promise<CanvasSnapshot | undefined>;
  checkpoints(required: { readonly boardId: string }): Promise<readonly CanvasCheckpoint[]>;
  /** Atomically compare, write, and append or extend the checkpoint. No write on false or abort. */
  commit(required: CanvasCommit, optional?: { readonly signal?: CanvasSignal }): Promise<boolean>;
  finishTurn(required: CanvasTurn & { readonly status: CanvasTurnStatus }): Promise<void>;
}

export interface CanvasSourceRange {
  readonly start: number;
  readonly end: number;
}

export interface CanvasElement {
  readonly handle: string;
  readonly start: number;
  readonly openEnd: number;
  /** Absent unless the element has only text content and an explicit closing tag. */
  readonly text?: CanvasSourceRange;
  /** Offsets of the entire style attribute, including the name and quotes. Value is the raw content. */
  readonly style?: CanvasSourceRange & { readonly value: string };
  /** Exact inner-content offsets when the parser located a safe, explicitly closed region. */
  readonly inner?: CanvasSourceRange;
}

export interface CanvasHtmlPort {
  elements(required: { readonly html: string }): readonly CanvasElement[];
}

export interface CanvasRenderPort {
  render(required: {
    readonly board: CanvasSnapshot;
    readonly principal: Principal;
    readonly screenId?: string;
    readonly format: 'png' | 'pdf' | 'svg';
    readonly fullPage: boolean;
  }, optional?: { readonly signal?: CanvasSignal }): Promise<{
    readonly bytes: Uint8Array;
    readonly mime: CanvasMime;
    readonly geometry?: CanvasMarkupGeometry;
  }>;
}

export interface CanvasOutputPort {
  put(required: {
    readonly bytes: Uint8Array;
    readonly mime: CanvasMime;
    readonly principal: Principal;
    readonly boardId: string;
    readonly revision: number;
  }, optional?: { readonly signal?: CanvasSignal }): Promise<string>;
}

/** Optional browser-side measurement for the inspect command. The host owns the document and its authorization. */
export interface CanvasInspectPort {
  computed(required: {
    readonly screenId: string;
    readonly handle: string;
  }, optional?: { readonly signal?: CanvasSignal }): CanvasComputedInspection | Promise<CanvasComputedInspection>;
}

/** Optional geometry for the layout read-back. The host owns the document and its authorization. */
export interface CanvasLayoutPort {
  measure(required: {
    readonly screenId: string;
    readonly handles: readonly string[];
  }, optional?: { readonly signal?: CanvasSignal }): readonly CanvasLayoutMeasurement[] | Promise<readonly CanvasLayoutMeasurement[]>;
}

export interface DesignCanvasDependencies {
  readonly store: CanvasStore;
  readonly policy: ToolPolicy;
  readonly html: CanvasHtmlPort;
  readonly render?: CanvasRenderPort;
  readonly output?: CanvasOutputPort;
  readonly inspect?: CanvasInspectPort;
  readonly layout?: CanvasLayoutPort;
  /** Vector geometry for `design.vector.boolean`. Without it that command reports a specific error. */
  readonly pathOps?: CanvasPathOpsPort;
  readonly now?: () => number;
}

/** Browser-independent board facade. A host routes layout saves through the registered command,
 * and publishes acknowledged snapshots (including remote edits) through this subscription. */
export interface BoardStorePort {
  read(required: { readonly boardId: string }): Promise<CanvasSnapshot | undefined>;
  subscribe(required: { readonly boardId: string; readonly onSnapshot: (board: CanvasSnapshot) => void }): () => void;
  saveLayout(required: {
    readonly boardId: string;
    readonly expectedRevision: number;
    readonly items: readonly BoardArrangement[];
    readonly drawing: readonly CanvasDrawingElement[];
  }, optional?: { readonly signal?: CanvasSignal }): Promise<boolean>;
  saveThumbnail?(required: {
    readonly boardId: string; readonly screenId: string; readonly expectedRevision: number; readonly ref: string;
  }, optional?: { readonly signal?: CanvasSignal }): Promise<boolean>;
}
