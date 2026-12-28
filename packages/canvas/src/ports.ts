import type { Principal, RunRef, ToolExecutionContext, ToolPolicy } from '@jini-ai/core';
import type {
  CanvasCheckpoint, CanvasContrastSample, CanvasDrawingElement, CanvasMarkupGeometry, CanvasMeasurement, CanvasMime, CanvasSnapshot, CanvasTurnStatus,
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

export interface CanvasSourceAttribute {
  readonly name: string;
  readonly value: string;
  readonly namespace?: string;
  readonly prefix?: string;
  readonly range?: CanvasSourceRange;
}

/** Elements in parsed tree pre-order. All ranges index the original UTF-16 source. */
export interface CanvasSourceNode {
  readonly parent: number | null;
  readonly namespace: string;
  readonly tag: string;
  readonly attributes: readonly CanvasSourceAttribute[];
  readonly directText: string;
  readonly handle?: string;
  readonly opening?: CanvasSourceRange;
  /** Explicit boundaries for ordinary HTML containers. Inspection alone cannot authorize an edit. */
  readonly inner?: CanvasSourceRange;
  readonly outer?: CanvasSourceRange;
  readonly recovered: boolean;
  readonly raw: boolean;
}

export interface CanvasSourceProblem {
  readonly code: `canvas.source.${string}`;
  readonly message: string;
  readonly range?: CanvasSourceRange;
}

export interface CanvasSourceAnalysis {
  readonly nodes: readonly CanvasSourceNode[];
  readonly problems: readonly CanvasSourceProblem[];
}

export type CanvasSourceAnalyzer = (required: {
  readonly html: string;
  readonly contextTag?: string;
}) => CanvasSourceAnalysis;

export interface CanvasHtmlPort {
  readonly analyze?: CanvasSourceAnalyzer;
  elements(required: { readonly html: string }): readonly CanvasElement[];
}

export interface CanvasRenderPort {
  /** Optional screen snapshot SVG renderer. The host owns SVG safety and download delivery. */
  renderSvg?(required: {
    readonly board: CanvasSnapshot;
    readonly principal: Principal;
    readonly screenId: string;
  }, options: { readonly signal: CanvasSignal }): Promise<{
    readonly bytes: Uint8Array;
    readonly mime: 'image/svg+xml';
  }>;
  render(required: {
    readonly board: CanvasSnapshot;
    readonly principal: Principal;
    readonly screenId?: string;
    readonly format: 'png' | 'pdf';
    readonly fullPage: boolean;
  }, optional?: { readonly signal?: CanvasSignal }): Promise<{
    readonly bytes: Uint8Array;
    readonly mime: CanvasMime;
    readonly geometry?: CanvasMarkupGeometry;
  }>;
}

export interface CanvasMeasureRequest {
  readonly board: CanvasSnapshot;
  readonly principal: Principal;
  readonly screenId: string;
  readonly handles: readonly string[];
}

export interface CanvasMeasurePort {
  measure(required: CanvasMeasureRequest, options: { readonly signal: CanvasSignal }): Promise<readonly CanvasMeasurement[]>;
}

export type CanvasLintRequest = Omit<CanvasMeasureRequest, 'handles'>;

export interface CanvasAuditViolation {
  readonly rule: string;
  readonly handle?: string;
}

export interface CanvasLintChecks {
  readonly contrast: boolean;
  readonly samples: readonly CanvasContrastSample[];
  /** Present when an audit ran, including when it found no violations. */
  readonly audit?: readonly CanvasAuditViolation[];
}

export interface CanvasLintPort {
  check(required: CanvasLintRequest, options: { readonly signal: CanvasSignal }): Promise<CanvasLintChecks>;
}

export const maxContrastSamples = 500;
export const maxAuditViolations = 500;

// Keep browser readback and validation on the same bounded set of computed longhands.
export const measuredProperties: ReadonlySet<string> = new Set([
  'display', 'position', 'box-sizing', 'width', 'height', 'min-width', 'min-height', 'max-width', 'max-height',
  'top', 'right', 'bottom', 'left', 'overflow-x', 'overflow-y',
  'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
  'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
  'border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width',
  'flex-direction', 'flex-wrap', 'flex-grow', 'flex-shrink', 'flex-basis', 'align-items', 'align-self',
  'justify-content', 'row-gap', 'column-gap', 'grid-template-columns', 'grid-template-rows',
  'font-family', 'font-size', 'font-style', 'font-weight', 'line-height', 'letter-spacing', 'color', 'background-color',
]);

export const maxMeasuredStyleLength = 1024;
export const maxMeasureHandles = 500;

export interface CanvasOutputPort {
  put(required: {
    readonly bytes: Uint8Array;
    readonly mime: CanvasMime;
    readonly principal: Principal;
    readonly boardId: string;
    readonly revision: number;
  }, optional?: { readonly signal?: CanvasSignal }): Promise<string>;
}

export interface DesignCanvasDependencies {
  readonly store: CanvasStore;
  readonly policy: ToolPolicy;
  readonly html: CanvasHtmlPort;
  readonly measure?: CanvasMeasurePort;
  readonly lint?: CanvasLintPort;
  readonly render?: CanvasRenderPort;
  readonly output?: CanvasOutputPort;
  readonly now?: () => number;
  readonly pathOps?: CanvasPathOpsPort;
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
