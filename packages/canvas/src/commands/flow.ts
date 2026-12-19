import type { CanvasFlowState, CanvasHotspot, CanvasSnapshot } from '../contracts.js';

function back({ state, board }: { state: CanvasFlowState; board: CanvasSnapshot }): CanvasFlowState {
  if (state.overlayId !== undefined) return { screenId: state.screenId, history: state.history };
  const index = state.history.findLastIndex(id => board.screens.some(screen => screen.id === id));
  if (index < 0) return state;
  return { screenId: state.history[index]!, history: state.history.slice(0, index) };
}

/** Applies prototype data only. Generated screen scripts are never consulted. */
export function stepFlow({ board, state, hotspotId }: {
  readonly board: CanvasSnapshot;
  readonly state: CanvasFlowState;
  readonly hotspotId: string;
}): CanvasFlowState {
  const source = state.overlayId ?? state.screenId;
  const link = board.hotspots.find(row => row.id === hotspotId && row.screenId === source);
  if (!link) return state;
  if (link.action === 'back') return back({ board, state });
  const target = board.screens.find(screen => screen.id === link.targetId);
  if (!target) return state;
  if (link.action === 'overlay') return { ...state, overlayId: target.id };
  return { screenId: target.id, history: [...state.history, state.screenId] };
}

export function replaceHotspot({ board, link }: { board: CanvasSnapshot; link: CanvasHotspot }): CanvasSnapshot {
  return { ...board, hotspots: [...board.hotspots.filter(row => row.id !== link.id), link] };
}
