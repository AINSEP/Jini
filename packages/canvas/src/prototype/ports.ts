import type { BoardDocumentPort } from '../board/ports.js';
import type { CanvasFlowTransition, CanvasMeasurement, CanvasScreen, CanvasSnapshot } from '../contracts.js';

export interface PrototypeMeasureRequest {
  readonly screen: CanvasScreen;
  readonly handles: readonly string[];
  readonly body: string;
  readonly viewport: { readonly width: number; readonly height: number };
  readonly signal: AbortSignal;
}

export interface PrototypePlayerError extends Error {
  readonly code: string;
}

export interface CanvasTransitionMatch {
  readonly from: CanvasMeasurement['box'];
  readonly to: CanvasMeasurement['box'];
}

export interface CanvasTransitionRequest {
  readonly from: HTMLElement;
  readonly to: HTMLElement;
  readonly transition: CanvasFlowTransition;
  readonly matches: readonly CanvasTransitionMatch[];
  /** Apply the playback step and wait for the destination wrapper to render. */
  readonly commit: () => Promise<void>;
  readonly signal: AbortSignal;
}

export interface CanvasTransitionPort {
  run(request: CanvasTransitionRequest): Promise<void>;
}

export interface PrototypePlayerProps {
  readonly board: CanvasSnapshot;
  readonly documents: Pick<BoardDocumentPort, 'resolveDocument'>;
  /** Measure the authorized body at the supplied viewport in unscaled CSS pixels. */
  readonly measure: (request: PrototypeMeasureRequest) => Promise<readonly CanvasMeasurement[]>;
  readonly onError: (error: PrototypePlayerError) => void;
  /** Defaults to the browser View Transitions API when available. */
  readonly transition?: CanvasTransitionPort;
}
