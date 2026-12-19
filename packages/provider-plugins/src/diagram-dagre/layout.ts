/** Deterministic layered layout for diagram specs: rank by longest path, order each rank by
 * barycenter sweeps, then place boxes and route orthogonal edges. The same spec always yields the
 * same positions (no DOM measurement, no randomness, no clock), which is what makes it testable
 * and what keeps a re-render from jumping.
 *
 * The algorithm is the classic Sugiyama pipeline dagre implements; it lives here rather than in a
 * dependency so the neutral contract stays dependency-free and the artifact has nothing to bundle.
 */
import type { DiagramEdge, DiagramRow, DiagramSpec } from '@jini-ai/core/contracts/diagrams';

export interface DiagramPoint { readonly x: number; readonly y: number }
export interface DiagramLayoutRow { readonly id: string; readonly y: number }
export interface DiagramLayoutNode {
  readonly id: string;
  readonly x: number; readonly y: number;
  readonly width: number; readonly height: number;
  /** Vertical center of the title line. */
  readonly titleY: number;
  readonly subtitleY?: number | undefined;
  readonly rows: readonly DiagramLayoutRow[];
}
export interface DiagramLayoutEdge {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly points: readonly DiagramPoint[];
  readonly label?: string | undefined;
  readonly labelPoint: DiagramPoint;
  readonly arrow: 'none' | 'end' | 'both';
  readonly style: 'solid' | 'dashed';
}
export interface DiagramLayout {
  readonly width: number;
  readonly height: number;
  readonly nodes: readonly DiagramLayoutNode[];
  readonly edges: readonly DiagramLayoutEdge[];
}

const PADDING = 20;
const GAP_RANK = 90;
const GAP_NODE = 24;
const HEADER_HEIGHT = 34;
const SUBTITLE_HEIGHT = 18;
const ROW_HEIGHT = 22;
const FOOTER_HEIGHT = 10;
const MIN_WIDTH = 150;
const MAX_WIDTH = 340;
const CHAR_WIDTH = 7;
const ROW_CHAR_WIDTH = 6.4;
const DETOUR = 28;
export const MAX_EDGE_LABEL_CHARS = 40;

export function edgeLabelWidth(label: string): number {
  return Math.min([...label].length, MAX_EDGE_LABEL_CHARS) * 6.2 + 10;
}

interface RankBand { readonly start: number; readonly end: number }

function clamp({ value, min, max }: { value: number; min: number; max: number }): number {
  return Math.min(max, Math.max(min, value));
}

function textWidth({ text, perChar = CHAR_WIDTH }: { text: string; perChar?: number }): number {
  return [...text].length * perChar;
}

/** Spread-free maximum, so an unbounded number of nodes or rows can never overflow the call stack. */
function widest({ values }: { values: readonly number[] }): number {
  return values.reduce((max, value) => Math.max(max, value), 0);
}

function rowWidth({ row }: { row: DiagramRow }): number {
  const badge = row.badge === undefined ? 0 : textWidth({ text: row.badge, perChar: ROW_CHAR_WIDTH }) + 16;
  const detail = row.detail === undefined ? 0 : textWidth({ text: row.detail, perChar: ROW_CHAR_WIDTH }) + 12;
  return textWidth({ text: row.label, perChar: ROW_CHAR_WIDTH }) + badge + detail;
}

/** Content-driven box size: wide enough for the longest line, capped so one long label cannot
 * stretch a rank across the page (the renderer truncates instead of overflowing). */
function nodeSize({ title, subtitle, rows }: { title: string; subtitle?: string | undefined; rows: readonly DiagramRow[] }): { width: number; height: number } {
  let contentWidth = Math.max(textWidth({ text: title }), subtitle === undefined ? 0 : textWidth({ text: subtitle, perChar: ROW_CHAR_WIDTH }));
  for (const row of rows) contentWidth = Math.max(contentWidth, rowWidth({ row }));
  const width = clamp({ value: contentWidth + 28, min: MIN_WIDTH, max: MAX_WIDTH });
  const header = HEADER_HEIGHT + (subtitle === undefined ? 0 : SUBTITLE_HEIGHT);
  return { width, height: header + rows.length * ROW_HEIGHT + FOOTER_HEIGHT };
}

// A node keeps the longest rank offered by any predecessor.
export function nextDiagramRank(currentRank: number | undefined, predecessorRank: number | undefined): number {
  return Math.max(currentRank ?? 0, (predecessorRank ?? 0) + 1);
}

/** Longest-path ranks in topological order (Kahn), O(V + E). A cycle leaves its nodes unqueued;
 * they keep the ranks relaxed so far, so a cyclic graph still terminates deterministically. */
function assignRanks({ ids, edges }: { ids: readonly string[]; edges: readonly DiagramEdge[] }): ReadonlyMap<string, number> {
  const rank = new Map(ids.map((id) => [id, 0]));
  const outgoing = new Map(ids.map((id) => [id, [] as string[]]));
  const indegree = new Map(ids.map((id) => [id, 0]));
  for (const { from, to } of edges) {
    if (!outgoing.has(from) || !indegree.has(to)) continue;
    outgoing.get(from)!.push(to);
    indegree.set(to, (indegree.get(to) ?? 0) + 1);
  }
  // Declaration order seeds the queue, so the ranking never depends on map iteration.
  const queue = ids.filter((id) => (indegree.get(id) ?? 0) === 0);
  for (let head = 0; head < queue.length; head++) {
    const id = queue[head]!;
    for (const next of outgoing.get(id) ?? []) {
      rank.set(next, nextDiagramRank(rank.get(next), rank.get(id)));
      indegree.set(next, (indegree.get(next) ?? 1) - 1);
      if (indegree.get(next) === 0) queue.push(next);
    }
  }
  return rank;
}

/** Compress used rank values to 0..k so a sparse or cyclic ranking leaves no empty bands. */
function compressRanks({ ids, rank }: { ids: readonly string[]; rank: ReadonlyMap<string, number> }): ReadonlyMap<string, number> {
  const used = [...new Set(ids.map((id) => rank.get(id) ?? 0))].sort((a, b) => a - b);
  const byValue = new Map(used.map((value, index) => [value, index]));
  return new Map(ids.map((id) => [id, byValue.get(rank.get(id) ?? 0) ?? 0]));
}

function rankGroups({ ids, rank }: { ids: readonly string[]; rank: ReadonlyMap<string, number> }): string[][] {
  const groups: string[][] = [];
  for (const id of ids) {
    const index = rank.get(id) ?? 0;
    (groups[index] ??= []).push(id);
  }
  return groups.map((group) => group ?? []);
}

interface Neighbors { readonly previous: ReadonlyMap<string, readonly string[]>; readonly next: ReadonlyMap<string, readonly string[]> }

function neighborsOf({ ids, edges, rank }: { ids: readonly string[]; edges: readonly DiagramEdge[]; rank: ReadonlyMap<string, number> }): Neighbors {
  const previous = new Map<string, string[]>(ids.map((id) => [id, []]));
  const next = new Map<string, string[]>(ids.map((id) => [id, []]));
  for (const { from, to } of edges) {
    if (rank.get(to)! !== rank.get(from)! + 1) continue;
    previous.get(to)!.push(from); next.get(from)!.push(to);
  }
  return { previous, next };
}

/** One barycenter sweep over every rank: sort by the mean position of adjacent-rank neighbors,
 * keeping the current position for a node with none. Stable via the index tie-breaker. */
function sweep({ groups, adjacency }: { groups: string[][]; adjacency: ReadonlyMap<string, readonly string[]> }, _options: Record<string, never> = {}): void {
  const positions = new Map(groups.flatMap((group) => group.map((id, index) => [id, index] as const)));
  for (const group of groups) {
    const scored = group.map((id, index) => {
      const adjacent = adjacency.get(id) ?? [];
      const barycenter = adjacent.length === 0 ? index : adjacent.reduce((sum, other) => sum + (positions.get(other) ?? 0), 0) / adjacent.length;
      return { id, barycenter, index };
    });
    scored.sort((a, b) => a.barycenter - b.barycenter || a.index - b.index);
    scored.forEach(({ id }, index) => {
      group[index] = id;
      positions.set(id, index);
    });
  }
}

function orderRanks({ groups, neighbors }: { groups: string[][]; neighbors: Neighbors }): string[][] {
  // Both traversals share the rank arrays so each sweep sees the preceding sweep's order.
  const backward = [...groups].reverse();
  for (let pass = 0; pass < 4; pass++) {
    sweep({ groups, adjacency: neighbors.previous });
    sweep({ groups: backward, adjacency: neighbors.next });
  }
  return groups;
}

// Center the box in the flow axis and advance by its size in the cross axis.
export function rankBoxPlacement({ width, height, direction, flow, thickness, cross }: {
  width: number; height: number; direction: 'right' | 'down'; flow: number; thickness: number; cross: number;
}): { x: number; y: number; crossAdvance: number } {
  const x = direction === 'right' ? flow + (thickness - width) / 2 : cross;
  const y = direction === 'right' ? cross : flow + (thickness - height) / 2;
  return { x, y, crossAdvance: (direction === 'right' ? height : width) + GAP_NODE };
}

/** Layer thickness is the widest box in the rank; boxes stack with a fixed gap. */
function placeRanks({ groups, sizes, direction, inset }: {
  inset: number;
  groups: readonly string[][];
  sizes: ReadonlyMap<string, { width: number; height: number }>;
  direction: 'right' | 'down';
}): { placed: Map<string, DiagramLayoutNode>; bands: RankBand[] } {
  const bands: RankBand[] = [];
  const placed = new Map<string, DiagramLayoutNode>();
  let flow = PADDING + inset;
  for (const group of groups) {
    const thickness = widest({ values: group.map((id) => (direction === 'right' ? sizes.get(id)!.width : sizes.get(id)!.height)) });
    let cross = PADDING;
    for (const id of group) {
      const { width, height } = sizes.get(id)!;
      const { x, y, crossAdvance } = rankBoxPlacement({ width, height, direction, flow, thickness, cross });
      placed.set(id, layoutNode({ id, x, y, width, height, rows: [] }));
      cross += crossAdvance;
    }
    bands.push({ start: flow, end: flow + thickness });
    flow += thickness + GAP_RANK;
  }
  return { placed, bands };
}

function layoutNode({ id, x, y, width, height, rows }: { id: string; x: number; y: number; width: number; height: number; rows: readonly DiagramLayoutRow[] }): DiagramLayoutNode {
  const titleY = y + HEADER_HEIGHT / 2;
  return { id, x, y, width, height, titleY, rows };
}

/** Recompute the row anchors now that the box's final y is known. */
function withRows({ node, rows, subtitle }: { node: DiagramLayoutNode; rows: readonly DiagramRow[]; subtitle?: string | undefined }): DiagramLayoutNode {
  const header = HEADER_HEIGHT + (subtitle === undefined ? 0 : SUBTITLE_HEIGHT);
  const layoutRows = rows.map((row, index) => ({ id: row.id, y: node.y + header + index * ROW_HEIGHT + ROW_HEIGHT / 2 }));
  return {
    ...node,
    ...(subtitle === undefined ? {} : { subtitleY: node.y + HEADER_HEIGHT + SUBTITLE_HEIGHT / 2 }),
    rows: layoutRows,
  };
}

type RoutedNode = DiagramLayoutNode & { readonly rowCoordinates: ReadonlyMap<string, number> };

function indexRowCoordinates(node: DiagramLayoutNode): RoutedNode {
  const rowCoordinates = new Map<string, number>();
  for (const { id, y } of node.rows) {
    // Direct layout callers still resolve repeated row IDs to the first row.
    if (!rowCoordinates.has(id)) rowCoordinates.set(id, y);
  }
  return { ...node, rowCoordinates };
}

function rowY({ node, rowId }: { node: RoutedNode; rowId: string | undefined }): number {
  const center = node.y + node.height / 2;
  return rowId === undefined ? center : node.rowCoordinates.get(rowId) ?? center;
}

/** A downward row connection turns in the gutter beside the box, preserving the row's y. */
function verticalPort({ node, rowId, outgoing }: {
  node: RoutedNode; rowId: string | undefined; outgoing: boolean;
}): DiagramPoint[] {
  if (rowId === undefined) {
    return [{ x: node.x + node.width / 2, y: outgoing ? node.y + node.height : node.y }];
  }
  const y = rowY({ node, rowId });
  const x = outgoing ? node.x + node.width : node.x;
  return [{ x, y }, { x: x + (outgoing ? 1 : -1) * GAP_NODE / 2, y }];
}

function routePoints({ from, to, edge, direction, bounds }: {
  from: RoutedNode; to: RoutedNode; edge: DiagramEdge;
  direction: 'right' | 'down'; bounds: { width: number; height: number };
}): DiagramPoint[] {
  if (direction === 'right') {
    const start = { x: from.x + from.width, y: rowY({ node: from, rowId: edge.fromRow }) };
    const end = { x: to.x, y: rowY({ node: to, rowId: edge.toRow }) };
    if (end.x >= start.x) {
      const mid = (start.x + end.x) / 2;
      return [start, { x: mid, y: start.y }, { x: mid, y: end.y }, end];
    }
    const detour = bounds.height + DETOUR;
    return [start, { x: start.x + DETOUR, y: start.y }, { x: start.x + DETOUR, y: detour }, { x: end.x - DETOUR, y: detour }, { x: end.x - DETOUR, y: end.y }, end];
  }
  const start = verticalPort({ node: from, rowId: edge.fromRow, outgoing: true });
  const end = verticalPort({ node: to, rowId: edge.toRow, outgoing: false }).reverse();
  const startX = start.at(-1)!.x;
  const endX = end[0]!.x;
  const bottom = from.y + from.height;
  if (to.y >= bottom) {
    const mid = (bottom + to.y) / 2;
    return [...start, { x: startX, y: mid }, { x: endX, y: mid }, ...end];
  }
  const detour = bounds.width + DETOUR;
  return [...start, { x: startX, y: bottom + DETOUR }, { x: detour, y: bottom + DETOUR }, { x: detour, y: to.y - DETOUR }, { x: endX, y: to.y - DETOUR }, ...end];
}

/** Turn outside the full endpoint ranks, then cross the skipped ranks outside the node bounds. */
function routeShortcut({ from, to, edge, direction, bounds, fromBand, toBand }: {
  from: DiagramLayoutNode; to: DiagramLayoutNode; edge: DiagramEdge;
  direction: 'right' | 'down'; bounds: { width: number; height: number };
  fromBand: RankBand; toBand: RankBand;
}): { points: DiagramPoint[]; labelPoint: DiagramPoint } {
  const exit = fromBand.end + GAP_RANK / 2;
  const entrance = toBand.start - GAP_RANK / 2;
  // Horizontal layouts use the bottom lane, where even a wide label clears the boxes vertically.
  if (direction === 'right') {
    const start = { x: from.x + from.width, y: rowY({ node: from, rowId: edge.fromRow }) };
    const end = { x: to.x, y: rowY({ node: to, rowId: edge.toRow }) };
    const y = bounds.height + DETOUR;
    return {
      points: [start, { x: exit, y: start.y }, { x: exit, y }, { x: entrance, y }, { x: entrance, y: end.y }, end],
      labelPoint: { x: (exit + entrance) / 2, y },
    };
  }
  const start = verticalPort({ node: from, rowId: edge.fromRow, outgoing: true });
  const end = verticalPort({ node: to, rowId: edge.toRow, outgoing: false }).reverse();
  // The right-hand lane needs room for the label's left half as well as the edge stroke.
  const x = bounds.width + DETOUR + edgeLabelWidth(edge.label ?? '') / 2;
  return {
    points: [...start, { x: start.at(-1)!.x, y: exit }, { x, y: exit }, { x, y: entrance }, { x: end[0]!.x, y: entrance }, ...end],
    labelPoint: { x, y: (exit + entrance) / 2 },
  };
}

function midpoint({ points }: { points: readonly DiagramPoint[] }): DiagramPoint {
  let best = { length: -1, point: points[0]! };
  for (let index = 1; index < points.length; index++) {
    const a = points[index - 1]!; const b = points[index]!;
    const length = Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
    if (length > best.length) best = { length, point: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
  }
  return best.point;
}

/**
 * Lay a diagram spec out deterministically.
 * @complexity O(V + E) rounds × sweeps: O(4 × (V + E)) plus one ranking relaxation bounded by V.
 * @example layoutDiagram({ spec })
 */
export function layoutDiagram({ spec }: { spec: DiagramSpec }, _options: Record<string, never> = {}): DiagramLayout {
  const direction = spec.direction ?? 'right';
  const ids = spec.nodes.map(({ id }) => id);
  const known = new Set(ids);
  // Edges to unknown nodes are a validator error; layout stays total and simply skips them.
  const edges = spec.edges.filter(({ from, to }) => known.has(from) && known.has(to));
  const rank = compressRanks({ ids, rank: assignRanks({ ids, edges }) });
  const groups = orderRanks({ groups: rankGroups({ ids, rank }), neighbors: neighborsOf({ ids, edges, rank }) });
  const sizes = new Map(spec.nodes.map((node) => [node.id, nodeSize({ title: node.title, subtitle: node.subtitle, rows: node.rows ?? [] })]));
  // Leave room before the first rank for a returning edge, including a self-loop.
  const inset = edges.some(({ to }) => rank.get(to) === 0) ? DETOUR : 0;
  const { placed, bands } = placeRanks({ groups, sizes, direction, inset });
  const nodes = spec.nodes.map((node) => withRows({ node: placed.get(node.id)!, rows: node.rows ?? [], subtitle: node.subtitle }));
  const byId = new Map(nodes.map((node) => [node.id, indexRowCoordinates(node)]));
  const bounds = {
    width: widest({ values: nodes.map((node) => node.x + node.width) }),
    height: widest({ values: nodes.map((node) => node.y + node.height) }),
  };
  const layoutEdges = edges.map((edge, index): DiagramLayoutEdge => {
    const input = { from: byId.get(edge.from)!, to: byId.get(edge.to)!, edge, direction, bounds };
    const fromRank = rank.get(edge.from)!;
    const toRank = rank.get(edge.to)!;
    // A shortcut crosses a whole rank, so use the endpoint gutters to bypass its boxes.
    const shortcut = toRank > fromRank + 1
      ? routeShortcut({ ...input, fromBand: bands[fromRank]!, toBand: bands[toRank]! })
      : undefined;
    const points = shortcut?.points ?? routePoints(input);
    return {
      id: edge.id ?? `${edge.from}->${edge.to}#${index}`, from: edge.from, to: edge.to, points,
      labelPoint: shortcut?.labelPoint ?? midpoint({ points }),
      arrow: edge.arrow ?? 'end', style: edge.style ?? 'solid',
      ...(edge.label === undefined ? {} : { label: edge.label }),
    };
  });
  // Keep the routing bounds fixed until every edge has chosen its detour.
  let { width, height } = bounds;
  for (const { points, label, labelPoint } of layoutEdges) {
    // Labels on outside lanes can extend beyond their path and need their own viewport space.
    if (label !== undefined) width = Math.max(width, labelPoint.x + edgeLabelWidth(label) / 2);
    for (const point of points) {
      width = Math.max(width, point.x);
      height = Math.max(height, point.y);
    }
  }
  return { width: width + PADDING, height: height + PADDING, nodes, edges: layoutEdges };
}
