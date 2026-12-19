import type { CanvasGrid, CanvasGuide, CanvasScreen } from '../contracts.js';
import { gridTracks } from '../guides/grid.js';
import type { CanvasPoint, CanvasSnapPort } from '../guides/ports.js';
import type { BoardSceneChange, BoardSceneElement } from './ports.js';

const SNAP_PIXELS = 5;

function alignmentPoints({ x, y, width, height }: BoardSceneElement): CanvasPoint[] {
  // The port matches axes independently, so three points cover all edges and centres.
  return [{ x, y }, { x: x + width / 2, y: y + height / 2 }, { x: x + width, y: y + height }];
}

// Keep track edges in authored order so equally close snap targets resolve as before.
export function gridAnchorEdges(grid: CanvasGrid, axis: CanvasGuide['axis'], span: number): number[] {
  if (grid.visible === false || grid.kind === (axis === 'x' ? 'rows' : 'columns')) return [];
  const tracks = gridTracks(grid, span);
  if (!tracks) return [];
  const edges: number[] = [];
  for (let index = 0; index < grid.count; index++) {
    const start = tracks.start + index * tracks.period;
    edges.push(start, start + tracks.size);
  }
  return edges;
}

function screenAnchors(screen: CanvasScreen, frame: BoardSceneElement): CanvasPoint[] {
  const scale = frame.width / screen.viewportWidth;
  const points: CanvasPoint[] = [];
  for (const axis of ['x', 'y'] as const) {
    const span = axis === 'x' ? screen.viewportWidth : frame.height / scale;
    function add(position: number): void {
      if (position < 0 || position > span) return;
      // Reuse the frame edge on the other axis so a ruler adds no phantom target.
      points.push({ x: frame.x, y: frame.y, [axis]: frame[axis] + position * scale });
    }
    for (const guide of screen.guides ?? []) {
      if (guide.axis === axis) add(guide.position);
    }
    for (const grid of screen.grids ?? []) {
      gridAnchorEdges(grid, axis, span).forEach(add);
    }
  }
  return points;
}

function translate(row: BoardSceneElement, delta: CanvasPoint): BoardSceneElement {
  const position = { x: row.x + delta.x, y: row.y + delta.y };
  // Free drawings persist their nested geometry, while managed items use the scene row.
  return row.drawing ? { ...row, ...position, drawing: { ...row.drawing, ...position } } : { ...row, ...position };
}

export function snapDrag({ scene, selectedIds, viewport, screens, snap }: BoardSceneChange & {
  screens: readonly CanvasScreen[]; snap: CanvasSnapPort;
}): { scene: readonly BoardSceneElement[]; guides: readonly CanvasGuide[] } {
  const selected = new Set(selectedIds);
  const agents = scene.filter(row => selected.has(row.id)).flatMap(alignmentPoints);
  const byId = new Map(screens.map(screen => [screen.id, screen]));
  const anchors = scene.filter(row => !selected.has(row.id)).flatMap(row => {
    const screen = byId.get(row.id);
    return screen ? [...alignmentPoints(row), ...screenAnchors(screen, row)] : alignmentPoints(row);
  });
  if (!agents.length || !anchors.length) return { scene, guides: [] };

  const result = snap.snap({ agents, anchors, threshold: SNAP_PIXELS / viewport.zoom });
  const guides = new Map<string, CanvasGuide>();
  for (const { axis, anchor } of result.hits) {
    const position = (anchors[anchor]![axis] + viewport[axis]) * viewport.zoom;
    const id = `${axis}-${position}`;
    guides.set(id, { id, axis, position });
  }
  // A corrected scene is echoed by the editor. Keep exact matches visible without
  // sending a second replacement (including sub-pixel rounding noise).
  const moved = Math.abs(result.x) > 1e-8 || Math.abs(result.y) > 1e-8;
  return {
    scene: moved ? scene.map(row => selected.has(row.id) ? translate(row, result) : row) : scene,
    guides: [...guides.values()],
  };
}
