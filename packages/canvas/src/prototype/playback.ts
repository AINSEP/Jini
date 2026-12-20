import { back, stepFlow } from '../commands/flow.js';
import { diagnosticLabel } from '../commands/input.js';
import type { CanvasFlowState, CanvasHotspot, CanvasMarkupGeometry, CanvasMeasurement, CanvasSnapshot } from '../contracts.js';
import type { PrototypePlayerError } from './ports.js';

export function playbackError(code: string, message: string): PrototypePlayerError {
  return Object.assign(new Error(`${message} Details: ${code}`), { code });
}

export function visibleScreen(state: CanvasFlowState): string {
  return state.overlayId ?? state.screenId;
}

export function targets(board: CanvasSnapshot, screenId: string) {
  const hits = new Map<string, { click?: CanvasHotspot; hover?: CanvasHotspot }>();
  let timer: CanvasHotspot | undefined;
  for (const link of board.hotspots) {
    if (link.screenId !== screenId) continue;
    const trigger = link.trigger ?? 'click';
    // Legacy duplicates use the first row in stored order, including timed links.
    if (trigger === 'after-delay') {
      timer ??= link;
      continue;
    }
    const hit = hits.get(link.handle) ?? {};
    hit[trigger] ??= link;
    hits.set(link.handle, hit);
  }
  return { hits, timer };
}

export function advance(
  board: CanvasSnapshot, state: CanvasFlowState, visited: Set<string>, link?: CanvasHotspot,
): CanvasFlowState {
  const next = link ? stepFlow({ board, state, hotspotId: link.id }) : back({ board, state });
  const destination = visibleScreen(next);
  // Manual steps start a fresh automatic chain, even if an action leaves the screen unchanged.
  if (link?.trigger !== 'after-delay') visited.clear();
  // A missing target/back history is a stable no-op, even for timed links.
  if (next === state) return state;
  if (visited.has(destination)) {
    throw playbackError('canvas.flow.cycle', `Timed navigation returned to ${diagnosticLabel(destination)}. Playback paused.`);
  }
  visited.add(destination);
  return next;
}

function validBox(box: CanvasMarkupGeometry): boolean {
  return !!box && [box.x, box.y, box.width, box.height].every(Number.isFinite)
    && box.width >= 0 && box.height >= 0;
}

export function measuredBoxes(handles: readonly string[], rows: readonly CanvasMeasurement[]): Map<string, CanvasMarkupGeometry> {
  const boxes = new Map<string, CanvasMarkupGeometry>();
  const pending = new Set(handles);
  // Require an exact batch so an adapter cannot map a different handle to a hit target.
  if (Array.isArray(rows) && rows.length === handles.length) {
    for (const row of rows) {
      if (!row || !pending.delete(row.handle) || !validBox(row.box)) break;
      boxes.set(row.handle, row.box);
    }
  }
  if (boxes.size !== handles.length) {
    throw playbackError('canvas.port.invalid', 'Prototype measurement returned invalid handle boxes.');
  }
  return boxes;
}
