import cmath from '@grida/cmath';
import { sameSnapDelta } from '../../board/snap.js';
import type { CanvasSnapPort, CanvasSnapRequest, CanvasSnapResult } from '../../board/ports.js';

function snap({ moving, targets, threshold }: CanvasSnapRequest): CanvasSnapResult {
  const { distance } = cmath.ext.snap.snap1D([...moving], [...targets], threshold);
  // Grida signals a miss with Infinity.
  if (!Number.isFinite(distance)) return { delta: 0, hits: [] };

  let delta: number | undefined;
  const hits: CanvasSnapResult['hits'][number][] = [];
  // Grida supplies separate index arrays. Recover ordered pairs and normalize fractional ties.
  moving.forEach((point, movingIndex) => {
    targets.forEach((target, targetIndex) => {
      const correction = target - point;
      // Tie tolerance can include a candidate just outside the caller’s radius.
      if (!sameSnapDelta(Math.abs(correction), Math.abs(distance)) || Math.abs(correction) > threshold) return;
      delta ??= correction;
      // A tie on the opposite side cannot align under the selected correction.
      if (sameSnapDelta(correction, delta)) hits.push({ movingIndex, targetIndex });
    });
  });
  return { delta: delta ?? 0, hits };
}

/** Bind the optional Grida math peer to the board's vendor-neutral snap port. */
export function createGridaSnap(): CanvasSnapPort {
  return {
    snap,
    measure: ({ from, to }) => ({
      dx: to.x - from.x,
      dy: to.y - from.y,
      distance: cmath.vector2.distance([from.x, from.y], [to.x, to.y]),
    }),
  };
}
