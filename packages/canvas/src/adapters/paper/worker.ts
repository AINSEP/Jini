import { parentPort, Worker, workerData } from 'node:worker_threads';
import type { PathValues, RegionValues } from 'paper/boolean';
import type { CanvasPathOpsPort } from '../../vector/ports.js';

type Normalize = Parameters<CanvasPathOpsPort['normalize']>[0];
type Combine = Parameters<CanvasPathOpsPort['combine']>[0];
export type Request = { kind: 'normalize'; input: Normalize } | { kind: 'combine'; input: Combine };
type Result = Awaited<ReturnType<CanvasPathOpsPort['normalize']>>;
export type Reply = Result | { code: `canvas.${string}`; message: string };
type Point = [number, number];
type Segment = [Point, Point, Point];
type Transform = (point: Point) => Point;
type BooleanApi = typeof import('paper/boolean');
type CurveClass = typeof import('paper/core').Curve;

const MAX_LENGTH = 16_000;
const MAX_SEGMENTS = 512;
const MAX_TOTAL_SEGMENTS = 2_048;
const coordinate = String.raw`[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?`;
const separator = String.raw`(?:[ \t\r\n]*,[ \t\r\n]*|[ \t\r\n]+)`;
const args = (count: number) => String.raw`[ \t\r\n]*${coordinate}(?:${separator}${coordinate}){${count - 1}}`;
const contour = new RegExp(String.raw`M${args(2)}(?:[ \t\r\n]*(?:L${args(2)}|C${args(6)}))+[ \t\r\n]*Z[ \t\r\n]*`, 'y');

export class PaperPathError extends Error {
  constructor(readonly code: `canvas.${string}`, readonly detail: string, options?: ErrorOptions) {
    super(`${detail} Details: ${code}`, options);
  }
}

function requirePath(d: string): number {
  let segments = 0;
  contour.lastIndex = 0;
  // Prove the whole input is canonical before calling Paper's permissive SVG parser.
  const source = typeof d === 'string' && d.length <= MAX_LENGTH ? d.trim() : '';
  while (contour.exec(source)) {
    segments = contour.lastIndex;
    if (segments === source.length) break;
  }
  const coordinates = source.match(new RegExp(coordinate, 'g')) ?? [];
  if (!segments || segments !== source.length || coordinates.some(value => !Number.isFinite(Number(value)))) {
    throw new PaperPathError('canvas.vector.path', 'Path must contain a bounded closed M/L/C/Z path.');
  }
  const count = source.match(/[LCZ]/g)!.length;
  if (count > MAX_SEGMENTS) {
    throw new PaperPathError('canvas.input.field', 'path.d must contain at most 512 segments.');
  }
  return count;
}

function splitSegment(segment: PathValues['segments'][number]): Segment {
  const [point, incoming, outgoing] = segment;
  // Paper supports a bare point as well as a point with relative handles.
  if (typeof point === 'number') return [[point, incoming as number], [0, 0], [0, 0]];
  return [point as Point, (incoming ?? [0, 0]) as Point, (outgoing ?? [0, 0]) as Point];
}

function regionFor(api: BooleanApi, input: Normalize): RegionValues {
  if (input.fillRule !== 'nonzero' && input.fillRule !== 'evenodd') {
    throw new PaperPathError('canvas.input.field', 'fillRule must be nonzero or evenodd.');
  }
  return { paths: api.parseSVGPath(input.d), fillRule: input.fillRule };
}

function place(api: BooleanApi, { path, frame }: Combine['operands'][number]): RegionValues {
  const sx = frame.width / path.viewWidth;
  const sy = frame.height / path.viewHeight;
  // Independent scale factors preserve a card resized on only one axis.
  if (![frame.x, frame.y, sx, sy].every(Number.isFinite) || sx <= 0 || sy <= 0) {
    throw new PaperPathError('canvas.input.field', 'Each operand frame must have a finite origin and positive scale on both axes.');
  }
  const region = regionFor(api, path);
  const scale: Transform = ([x, y]) => [x * sx, y * sy];
  const position: Transform = ([x, y]) => [x * sx + frame.x, y * sy + frame.y];
  return { ...region, paths: region.paths.map(({ segments, closed }) => ({
    closed, segments: segments.map(splitSegment).map(([point, incoming, outgoing]) =>
      [position(point), scale(incoming), scale(outgoing)]),
  })) };
}

function combine(api: BooleanApi, input: Combine): RegionValues {
  if (input.operands.length < 2 || input.operands.length > 8) {
    throw new PaperPathError('canvas.vector.operands', 'Select 2–8 existing vectors.');
  }
  const count = input.operands.reduce((total, { path }) => total + requirePath(path.d), 0);
  // Bound the total before parsing or running the boolean operation.
  if (count > MAX_TOTAL_SEGMENTS) {
    throw new PaperPathError('canvas.input.field', 'Operands must contain at most 2048 total segments.');
  }
  const regions = input.operands.map(operand => place(api, operand));
  const [first, ...rest] = regions as [RegionValues, ...RegionValues[]];
  const operations = {
    union: () => api.unite(regions),
    subtract: () => api.subtract(first, rest),
    intersect: () => api.intersect(first, rest),
    exclude: () => api.exclude(first, rest),
  };
  // The port can also be called by untyped JavaScript hosts.
  if (!Object.hasOwn(operations, input.operation)) {
    throw new PaperPathError('canvas.input.field', 'operation must be union, subtract, intersect or exclude.');
  }
  return operations[input.operation]();
}

function curvesFor(Curve: CurveClass, region: RegionValues) {
  return region.paths.map(({ segments }) => {
    const points = segments.map(splitSegment);
    return points.map(([from, , outgoing], index) => {
      const [to, incoming] = points[(index + 1) % points.length]!;
      return new Curve(from, outgoing, incoming, to);
    });
  });
}

type PaperCurve = InstanceType<CurveClass>;

function serialize(curves: PaperCurve[], { x, y }: Result['bounds']): string {
  const move = curves[0]!.point1;
  const commands = [`M ${move.x - x} ${move.y - y}`];
  for (const [index, curve] of curves.entries()) {
    const [x1, y1, cx1, cy1, cx2, cy2, x2, y2] = curve.values;
    // Z already draws a straight closing edge. A closing cubic must stay explicit.
    if (cx1 === x1 && cy1 === y1 && cx2 === x2 && cy2 === y2) {
      if (index < curves.length - 1) commands.push(`L ${x2 - x} ${y2 - y}`);
    } else {
      commands.push(`C ${cx1 - x} ${cy1 - y} ${cx2 - x} ${cy2 - y} ${x2 - x} ${y2 - y}`);
    }
  }
  return [...commands, 'Z'].join(' ');
}

function resultFor(Curve: CurveClass, region: RegionValues, operation: string): Result {
  if (!region.paths.length) {
    throw new PaperPathError('canvas.vector.empty', `${operation} produced no filled area. Operands retained.`);
  }
  const contours = curvesFor(Curve, region);
  const bounds = contours.flat().map(curve => curve.bounds).reduce((all, rect) => all.unite(rect));
  const { x, y, width, height } = bounds;
  // Use geometric extrema, which can be inside a cubic's control polygon.
  if (![x, y, width, height].every(Number.isFinite) || Math.abs(x) > 100_000 || Math.abs(y) > 100_000 ||
      width < 1 || height < 1 || width > 100_000 || height > 100_000) {
    throw new PaperPathError('canvas.vector.bounds', 'Result exceeds board bounds.');
  }
  const d = contours.map(curves => serialize(curves, bounds)).join(' ');
  requirePath(d);
  return { path: { d, fillRule: region.fillRule, viewWidth: width, viewHeight: height }, bounds: { x, y, width, height } };
}

function normalize(api: BooleanApi, input: Normalize): RegionValues {
  requirePath(input.d);
  return api.unite([regionFor(api, input)]);
}

async function execute(request: Request): Promise<Reply> {
  // Load only the headless APIs and only inside the disposable worker.
  const [api, { Curve }] = await Promise.all([import('paper/boolean'), import('paper/core')]);
  try {
    const { input } = request;
    const region = request.kind === 'normalize' ? normalize(api, request.input) : combine(api, request.input);
    return resultFor(Curve, region, 'operation' in input ? input.operation : 'normalize');
  } catch (error) {
    // Forward known diagnostics without leaking vendor error text or raw paths.
    if (error instanceof PaperPathError) return { code: error.code, message: error.detail };
    throw error;
  }
}

export function launch(request: Request): Worker {
  // An eval-based or loader-based host may have flags incompatible with worker files.
  return new Worker(new URL(import.meta.url), { execArgv: [], workerData: { canvasPaperRequest: request } });
}

// An adapter import in an unrelated worker must not start geometry work.
if (parentPort && workerData?.canvasPaperRequest) {
  const port = parentPort;
  void execute(workerData.canvasPaperRequest).then(reply => port.postMessage(reply));
}
