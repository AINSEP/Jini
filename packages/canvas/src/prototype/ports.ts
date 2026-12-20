import type { BoardDocumentPort } from '../board/ports.js';
import type { CanvasMeasurement, CanvasScreen, CanvasSnapshot } from '../contracts.js';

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

export interface PrototypePlayerProps {
  readonly board: CanvasSnapshot;
  readonly documents: Pick<BoardDocumentPort, 'resolveDocument'>;
  /** Measure the authorized body at the supplied viewport in unscaled CSS pixels. */
  readonly measure: (request: PrototypeMeasureRequest) => Promise<readonly CanvasMeasurement[]>;
  readonly onError: (error: PrototypePlayerError) => void;
  // TODO(row 27): Add the optional transition port and animate committed playback steps.
}
