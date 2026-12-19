import type { CanvasVectorPath } from '../contracts.js';
import type { CanvasSignal } from '../ports.js';

/** Boolean operations available to `design.vector.boolean`. Subtract and intersect fold left. */
export type CanvasPathOperation = 'union' | 'subtract' | 'intersect' | 'exclude';

/** Host-injected vector geometry. The paper adapter implements it; a host may inject another engine. */
export interface CanvasPathOpsPort {
  /** Combine closed operands into one path, folding in the given order. */
  combine(required: {
    readonly operands: readonly CanvasVectorPath[];
    readonly operation: CanvasPathOperation;
  }, optional?: { readonly signal?: CanvasSignal }): Promise<CanvasVectorPath>;
  /** Convert a stroked path into the filled outline of its stroke. */
  outlineStroke?(required: {
    readonly path: CanvasVectorPath;
    readonly width: number;
  }, optional?: { readonly signal?: CanvasSignal }): Promise<CanvasVectorPath>;
}
