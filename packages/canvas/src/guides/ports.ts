/** A point in screen CSS pixels, the same space as a screen's grid and guide positions. */
export interface CanvasPoint {
  readonly x: number;
  readonly y: number;
}

export type CanvasSnapAxis = 'x' | 'y';

/** One agent point that snapped to one anchor point on a single axis. */
export interface CanvasSnapHit {
  readonly axis: CanvasSnapAxis;
  /** Index into the agent points supplied to `snap`. */
  readonly agent: number;
  /** Index into the anchor points supplied to `snap`. */
  readonly anchor: number;
  /** Signed offset applied to the agent to reach the anchor. */
  readonly delta: number;
}

export interface CanvasSnapResult {
  /** Translation to apply to every agent point so the matched edges align. */
  readonly x: number;
  readonly y: number;
  readonly hits: readonly CanvasSnapHit[];
}

export interface CanvasMeasurement {
  readonly dx: number;
  readonly dy: number;
  readonly distance: number;
  /** Degrees counterclockwise from the positive x axis, normalized to [0, 360). */
  readonly angle: number;
  /** Short human-readable distance, for example `120 px` or `80 × 40 px`. */
  readonly label: string;
}

/** A labelled measurement drawn between two points, for example while dragging a guide. */
export interface CanvasMeasurementLine {
  readonly id?: string;
  readonly from: CanvasPoint;
  readonly to: CanvasPoint;
}

/** Host-supplied geometry for smart guides. The vendor-free overlay only needs these two operations. */
export interface CanvasSnapPort {
  /** Align agent points with nearby anchors and report which pairs matched. */
  snap(required: {
    readonly agents: readonly CanvasPoint[];
    readonly anchors: readonly CanvasPoint[];
    readonly threshold: number;
  }): CanvasSnapResult;
  /** Describe the distance and direction between two points for a measurement label. */
  measure(required: { readonly from: CanvasPoint; readonly to: CanvasPoint }): CanvasMeasurement;
}
