import { ToolInputError } from '@jini-ai/core';
import { exclude, formatSVGPath, intersect, parseSVGPath, subtract, unite } from 'paper/boolean';
import { outline } from 'paper/offset';
import type { CanvasVectorPath } from '../../contracts.js';
import type { CanvasPathOperation, CanvasPathOpsPort } from '../../vector/ports.js';

type PathValues = ReturnType<typeof parseSVGPath>[number];
type RegionValues = { paths: PathValues[]; fillRule: 'nonzero' | 'evenodd' };

function failed(message: string, code: string): never {
  throw new ToolInputError({ message: `${message} Details: ${code}` });
}

function parse(d: string): PathValues[] {
  try {
    return parseSVGPath(d);
  } catch {
    return failed('The SVG path data could not be read.', 'CANVAS_VECTOR_PATH_INVALID');
  }
}

function region({ d, fillRule = 'nonzero' }: CanvasVectorPath): RegionValues {
  const paths = parse(d);
  // A parsed path always has segments; an empty list means no move command was present.
  if (!paths.length) failed('The SVG path data could not be read.', 'CANVAS_VECTOR_PATH_INVALID');
  return { paths, fillRule };
}

function path({ paths, fillRule }: RegionValues): CanvasVectorPath {
  if (!paths.length) failed('The vector operation produced an empty path.', 'CANVAS_VECTOR_EMPTY_RESULT');
  return { d: formatSVGPath(paths), fillRule };
}

function first(regions: readonly RegionValues[]): RegionValues {
  const [head] = regions;
  if (!head) failed('Boolean operations need at least one vector operand.', 'CANVAS_VECTOR_OPERANDS_MISSING');
  return head;
}

const combine: Record<CanvasPathOperation, (regions: readonly RegionValues[]) => RegionValues> = {
  union: regions => unite([...regions]),
  subtract: regions => subtract(first(regions), regions.slice(1)),
  intersect: regions => intersect(first(regions), regions.slice(1)),
  exclude: regions => exclude(first(regions), regions.slice(1)),
};

export function createPaperPathOps(): CanvasPathOpsPort {
  return {
    async combine({ operands, operation }, { signal } = {}) {
      signal?.throwIfAborted();
      const regions = operands.map(region);
      first(regions);
      const combined = combine[operation](regions);
      signal?.throwIfAborted();
      return path(combined);
    },
    async outlineStroke({ path: stroked, width }, { signal } = {}) {
      signal?.throwIfAborted();
      if (!Number.isFinite(width) || width <= 0) failed('The stroke width must be a positive number.', 'CANVAS_VECTOR_STROKE_WIDTH');
      return path(outline(region(stroked).paths, { width }));
    },
  };
}
