import cmath from '@grida/cmath';
import { measurementLabel } from '../../guides/measure.js';
import type { CanvasPoint, CanvasSnapAxis, CanvasSnapHit, CanvasSnapPort } from '../../guides/ports.js';

interface Snap1DLike {
  readonly distance: number;
  readonly hit_agent_indices: readonly number[];
  readonly hit_anchor_indices: readonly number[];
}

function vector(point: CanvasPoint): [number, number] {
  return [point.x, point.y];
}

function hits(axis: CanvasSnapAxis, result: Snap1DLike | null | undefined,
  agents: readonly CanvasPoint[], anchors: readonly CanvasPoint[]): readonly CanvasSnapHit[] {
  if (!result || !Number.isFinite(result.distance)) return [];
  // cmath returns independent index sets. Several points can share one edge,
  // and equidistant anchors can include the opposite translation.
  return result.hit_agent_indices.flatMap(agent => {
    const anchor = result.hit_anchor_indices.find(index => anchors[index]![axis] - agents[agent]![axis] === result.distance);
    return anchor === undefined ? [] : [{ axis, agent, anchor, delta: result.distance }];
  });
}

/** Wraps `@grida/cmath` snapping and its distance/angle primitives as the canvas snap port. */
export function createGridaSnapPort(): CanvasSnapPort {
  return {
    snap: ({ agents, anchors, threshold }) => {
      if (!(threshold > 0)) return { x: 0, y: 0, hits: [] };
      const aligned = cmath.ext.snap.snap2DAxisAligned(agents.map(vector), anchors.map(vector), {
        x: threshold, y: threshold,
      });
      const x = aligned.x && Number.isFinite(aligned.x.distance) ? aligned.x.distance : 0;
      const y = aligned.y && Number.isFinite(aligned.y.distance) ? aligned.y.distance : 0;
      return { x, y, hits: [...hits('x', aligned.x, agents, anchors), ...hits('y', aligned.y, agents, anchors)] };
    },
    measure: ({ from, to }) => {
      const dx = to.x - from.x;
      const dy = to.y - from.y;
      const distance = cmath.vector2.distance(vector(from), vector(to));
      const angle = cmath.vector2.angle(vector(from), vector(to));
      return { dx, dy, distance, angle, label: measurementLabel({ dx, dy, distance }) };
    },
  };
}

export const gridaSnapPort: CanvasSnapPort = createGridaSnapPort();
