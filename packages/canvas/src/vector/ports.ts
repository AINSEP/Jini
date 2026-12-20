import type { CanvasVectorItem, CanvasVectorPath } from '../contracts.js';
import type { CanvasSignal } from '../ports.js';

export type CanvasPathOperation = 'union' | 'subtract' | 'intersect' | 'exclude';

type PathResult = {
  readonly path: CanvasVectorPath;
  /** Bounds before rebasing the returned path to its local origin. */
  readonly bounds: Readonly<{ x: number; y: number; width: number; height: number }>;
};

export interface CanvasPathOpsPort {
  normalize(required: {
    readonly d: string;
    readonly fillRule: CanvasVectorPath['fillRule'];
  }, optional?: { readonly signal?: CanvasSignal }): Promise<PathResult>;
  combine(required: {
    readonly operation: CanvasPathOperation;
    readonly operands: readonly {
      readonly path: CanvasVectorPath;
      /** Current board-space frame, with scale already applied to width and height. */
      readonly frame: Pick<CanvasVectorItem, 'x' | 'y' | 'width' | 'height'>;
    }[];
  }, optional?: { readonly signal?: CanvasSignal }): Promise<PathResult>;
}
