import { rejectInput } from '../commands/input.js';
import type { CanvasGuide } from '../contracts.js';

export type CanvasSnapAxis = 'x' | 'y';

export interface CanvasSnapRequest {
  readonly axis: CanvasSnapAxis;
  readonly moving: readonly number[];
  readonly targets: readonly number[];
  /** Maximum correction in board units. */
  readonly threshold: number;
}

export interface CanvasSnapResult {
  readonly delta: number;
  readonly hits: readonly { readonly movingIndex: number; readonly targetIndex: number }[];
}

export interface CanvasSnapPort {
  /** Return zero delta and empty hits on a miss. Ties prefer moving order, then target order. */
  snap(request: CanvasSnapRequest): CanvasSnapResult;
  /** Signed offsets from the first point to the second and Euclidean distance, in board units. */
  measure(request: {
    readonly from: { readonly x: number; readonly y: number };
    readonly to: { readonly x: number; readonly y: number };
  }): { readonly dx: number; readonly dy: number; readonly distance: number };
}

// Subtraction can give geometrically equal fractional displacements different last bits.
export function sameSnapDelta(a: number, b: number): boolean {
  return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= 8 * Number.EPSILON * Math.max(1, Math.abs(a), Math.abs(b));
}

function validHit(request: CanvasSnapRequest, delta: number, hit: CanvasSnapResult['hits'][number]): boolean {
  // A provider can send string or fractional indices even though the port is typed.
  if (!Number.isInteger(hit.movingIndex) || !Number.isInteger(hit.targetIndex)) return false;
  const moving = request.moving[hit.movingIndex];
  const target = request.targets[hit.targetIndex];
  return moving !== undefined && target !== undefined && sameSnapDelta(target - moving, delta);
}

/** Calculate one correction without mutating the board. */
export function snapAxis(
  port: CanvasSnapPort,
  { axis, moving, targets, zoom }: Omit<CanvasSnapRequest, 'threshold'> & { readonly zoom: number },
): CanvasSnapResult {
  const threshold = 5 / zoom;
  // An invalid viewport must never turn the five-pixel radius into an unbounded correction.
  if (!Number.isFinite(threshold) || threshold <= 0) {
    rejectInput('canvas.input.field', 'Snap zoom must give a positive finite threshold.');
  }
  const request = { axis, moving, targets, threshold };
  const result = port.snap(request);
  // Check untrusted port output before a driver can use indices or apply a correction.
  if (!Number.isFinite(result?.delta) || Math.abs(result.delta) > threshold) {
    rejectInput('canvas.port.invalid', 'CanvasSnapPort returned invalid snap delta.');
  }
  if (!Array.isArray(result.hits) || result.hits.some(hit => !hit || !validHit(request, result.delta, hit))) {
    rejectInput('canvas.port.invalid', 'CanvasSnapPort returned invalid snap hits.');
  }
  // A nonzero correction must identify the alignment it achieves.
  if (result.delta !== 0 && result.hits.length === 0) {
    rejectInput('canvas.port.invalid', 'CanvasSnapPort returned invalid snap hits.');
  }
  return result;
}

/** Project document guides onto a single board axis. The consumer applies zoom and pan. */
export function projectGuideAnchors(
  frame: { readonly x: number; readonly y: number; readonly width: number; readonly height: number; readonly viewportWidth: number },
  guides: readonly CanvasGuide[],
  axis: CanvasSnapAxis,
): readonly number[] {
  const scale = frame.width / frame.viewportWidth;
  const extent = axis === 'x' ? frame.width : frame.height;
  return guides
    // Filter in document units so a clipped guide never becomes a board target.
    .filter(guide => guide.axis === axis && guide.position >= 0 && guide.position <= extent / scale)
    .map(guide => frame[axis] + guide.position * scale);
}

type AxisRange = { readonly start: number; readonly end: number };

/** Find the displacement and resulting gap between the supplied adjacent edges. */
export function equalGap({ before, moving, after }: {
  readonly before: AxisRange; readonly moving: AxisRange; readonly after: AxisRange;
}): { readonly delta: number; readonly gap: number } | null {
  const leading = moving.start - before.end;
  const trailing = after.start - moving.end;
  // Overlapping neighbors do not define two visible gaps to balance.
  if (leading < 0 || trailing < 0) return null;
  return { delta: (trailing - leading) / 2, gap: (leading + trailing) / 2 };
}

// TODO(job 32): consume these helpers in the pre-drag hook and render live distances.
