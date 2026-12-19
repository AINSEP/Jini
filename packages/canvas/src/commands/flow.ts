import type { CanvasFlowState, CanvasFlowTransition, CanvasFlowTrigger, CanvasHotspot, CanvasSnapshot } from '../contracts.js';
import { choice, diagnosticLabel, fieldError, number, record, rejectInput, type Input } from './input.js';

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
  // TODO(row 26): Select the first matching trigger in stored order and schedule timers in the player.
  const source = state.overlayId ?? state.screenId;
  const link = board.hotspots.find(row => row.id === hotspotId && row.screenId === source);
  if (!link) return state;
  if (link.action === 'back') return back({ board, state });
  const target = board.screens.find(screen => screen.id === link.targetId);
  if (!target) return state;
  if (link.action === 'overlay') return { ...state, overlayId: target.id };
  return { screenId: target.id, history: [...state.history, state.screenId] };
}

function transitionFields(input: Input, allowed: readonly string[]): void {
  const unexpected = Object.keys(input).find(key => !allowed.includes(key));
  // Qualify nested fields so callers can correct the exact property.
  if (unexpected !== undefined) fieldError(`transition.${unexpected}`, 'a declared field', 'Unexpected field in the canvas command.');
}

function readTransition(value: unknown): CanvasFlowTransition {
  const input = record(value, 'transition');
  const kind = choice({ 'transition.kind': input.kind }, 'transition.kind', ['instant', 'dissolve', 'slide', 'push', 'smart']);
  const directional = kind === 'slide' || kind === 'push';
  // A direction is meaningful only for effects that move the screen across an axis.
  if (directional !== (input.direction !== undefined)) {
    rejectInput('canvas.flow.transition', `${kind} requires ${directional ? 'direction' : 'direction to be omitted'}.`);
  }
  // Instant has no timing fields to validate or preserve.
  if (kind === 'instant') {
    transitionFields(input, ['kind']);
    return { kind };
  }
  transitionFields(input, ['kind', 'durationMs', 'easing', 'direction']);
  const durationMs = number({ 'transition.durationMs': input.durationMs }, 'transition.durationMs', { min: 1, max: 2000, integer: true });
  const easing = choice({ 'transition.easing': input.easing }, 'transition.easing', ['linear', 'ease-in', 'ease-out', 'ease-in-out']);
  // Keep the stored transition discriminated for playback consumers.
  if (directional) {
    const direction = choice({ 'transition.direction': input.direction }, 'transition.direction', ['left', 'right', 'up', 'down']);
    return { kind, durationMs, easing, direction };
  }
  return { kind, durationMs, easing };
}

export function flowOptions(input: Input): Pick<CanvasHotspot, 'trigger' | 'delayMs' | 'transition'> {
  const trigger = input.trigger === undefined ? undefined : choice(input, 'trigger', ['click', 'hover', 'after-delay']);
  // An unused delay could become active during a later edit, so reject it.
  if (trigger !== 'after-delay' && input.delayMs !== undefined) {
    fieldError('delayMs', 'omitted unless trigger is after-delay', 'Unexpected delay.');
  }
  const delay = trigger === 'after-delay' ? { delayMs: number(input, 'delayMs', { min: 100, max: 60000, integer: true }) } : {};
  const transition = input.transition === undefined ? {} : { transition: readTransition(input.transition) };
  // Preserve the absent defaults in snapshots so existing click records need no migration.
  return trigger === undefined ? transition : { trigger, ...delay, ...transition };
}

function sharesTrigger(row: CanvasHotspot, link: CanvasHotspot, trigger: CanvasFlowTrigger): boolean {
  // Missing triggers in existing snapshots are clicks. Timed links are screen-wide.
  return row.id !== link.id && row.screenId === link.screenId && (row.trigger ?? 'click') === trigger
    && (trigger === 'after-delay' || row.handle === link.handle);
}

export function replaceHotspot({ board, link }: { board: CanvasSnapshot; link: CanvasHotspot }): CanvasSnapshot {
  const trigger = link.trigger ?? 'click';
  // Exclude the ID being replaced so editing a link can retain its own trigger.
  if (board.hotspots.some(row => sharesTrigger(row, link, trigger))) {
    rejectInput('canvas.flow.trigger', `Screen ${diagnosticLabel(link.screenId)} already uses this trigger.`);
  }
  const index = board.hotspots.findIndex(row => row.id === link.id);
  const hotspots = board.hotspots.filter(row => row.id !== link.id);
  // Replace in stored order so older snapshots retain stable playback precedence.
  hotspots.splice(index < 0 ? hotspots.length : index, 0, link);
  return { ...board, hotspots };
}
