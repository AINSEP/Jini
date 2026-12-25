import { clearDsmlArtifactSuppression } from './session-state.js';
import { createDsmlArtifactTextSuppressor } from './text-suppression.js';
import type { UnknownRecord } from './types.js';
import { isAcpCompletedStatus, isAcpTerminalFailureStatus, acpToolCallId, isAcpArtifactWriteLabel, isAcpArtifactWriteUpdate, acpArtifactWritePath } from './updates.js';
import { type AcpSessionState, type AcpSessionEffects } from './session-types.js';
import { mirrorNativeToolEvent } from './session-native-tools.js';
// Mirror artifact-write tool calls into the daemon's canonical
// tool_use/tool_result event shape so a run-artifacts scanner can see
// ACP file writes. Without this, an ACP agent that emits only
// text/status/thinking events (never a tool_use/tool_result pair)
// would report zero artifacts even when the run wrote artifacts.
//
// This path only feeds the NO-PROJECT fallback (project runs use the
// filesystem snapshot). Two correctness rules, both learned the hard
// way in review:
//   1. Defer emission to the TERMINAL frame and accumulate the best
//      concrete path across frames — ACP often sends `locations` only
//      on the completing update, and emitting on the first frame would
//      lock in a wrong/empty guess that a later path can't correct.
//   2. Never fabricate an artifact extension. `isArtifactPath` is what
//      decides whether a write counts; feeding it a real path lets it
//      correctly EXCLUDE non-artifact edits (`config.json`, `README.md`)
//      and INCLUDE real artifacts. A write that never carries a concrete
//      path stays keyed on its (extension-less) toolCallId, so it is
//      simply not counted rather than inflating the metric with a
//      synthetic `.html` — under-counting a truly opaque write is
//      acceptable; a false-positive artifact is not.
export function mirrorArtifactWriteToolEvent({
  state,
  effects,
  update,
  toolCallId,
}: {
  state: AcpSessionState;
  effects: AcpSessionEffects;
  update: UnknownRecord;
  toolCallId: string | null;
}, _optional: Record<string, never> = {}): void {
  if (!toolCallId || !isMirroredWriteCall({ state, update, toolCallId })) return;
  const st = artifactRunEventState({ state, toolCallId });
  if (!st.path) st.path = acpArtifactWritePath({ update });
  const failed = isAcpTerminalFailureStatus({ update });
  const shouldEmit = !st.emitted && (failed || isAcpCompletedStatus({ update }));
  if (!shouldEmit) return;
  st.emitted = true;
  effects.send({ event: 'agent', payload: {
    type: 'tool_use',
    id: toolCallId,
    name: 'Write',
    input: { file_path: artifactWriteFilePath({ path: st.path, toolCallId }) },
  } });
  effects.send({ event: 'agent', payload: { type: 'tool_result', toolUseId: toolCallId, isError: failed } });
  state.emittedConcreteToolEvent = true;
}

function isMirroredWriteCall({ state, update, toolCallId }: { state: AcpSessionState; update: UnknownRecord; toolCallId: string }): boolean {
  // A call already announced as the agent's own tool stays with that mirror to its end.
  const native = state.acpNativeToolCalls.get(toolCallId);
  if (native?.started || native?.reading) return false;
  return isAcpArtifactWriteLabel({ update }) || state.acpArtifactWriteToolCallIds.has(toolCallId);
}

/** What is known so far about one write call, created on its first frame. */
function artifactRunEventState({ state, toolCallId }: { state: AcpSessionState; toolCallId: string }) {
  const known = state.acpArtifactRunEventState.get(toolCallId);
  if (known) return known;
  const created = { path: null, emitted: false };
  state.acpArtifactRunEventState.set(toolCallId, created);
  return created;
}

function artifactWriteFilePath({ path, toolCallId }: { path: string | null; toolCallId: string }, _optional: Record<string, never> = {}): string { return path ?? toolCallId; }

/** Arms the DSML artifact suppressor when a tool_call/tool_call_update completes an artifact write, or disarms it once its owning write call terminally fails. */
export function updateDsmlSuppressorForToolCall({
  state,
  update,
  toolCallId,
}: {
  state: AcpSessionState;
  update: UnknownRecord;
  toolCallId: string | null;
}, _optional: Record<string, never> = {}): void {
  if (isAcpArtifactWriteUpdate({ update, writeToolCallIds: state.acpArtifactWriteToolCallIds })) {
    state.dsmlArtifactSuppressor = createDsmlArtifactTextSuppressor();
    state.dsmlArtifactSuppressorLastSuppressedChars = 0;
    state.dsmlArtifactSuppressorToolCallId = toolCallId;
    state.dsmlArtifactSuppressorArmedAfterText = state.emittedTextBuffer.length > 0;
    state.dsmlArtifactSuppressorSawIncrementalProse = false;
    if (toolCallId) state.acpArtifactWriteToolCallIds.delete(toolCallId);
    return;
  }
  if (!toolCallId || !isAcpTerminalFailureStatus({ update })) return;
  const ownsPendingWriteSuppression = toolCallId === state.dsmlArtifactSuppressorToolCallId;
  const ownsPendingWriteCall = state.acpArtifactWriteToolCallIds.has(toolCallId);
  state.acpArtifactWriteToolCallIds.delete(toolCallId);
  if (!ownsPendingWriteSuppression && !ownsPendingWriteCall) return;
  clearDsmlArtifactSuppression({ state });
}

/** Keeps a call's arguments for its permission request. A `pending` frame can carry an empty
 * placeholder while the model is still writing them, so it is not evidence of what will run. */
function recordToolCallInput({ state, update, toolCallId }: { state: AcpSessionState; update: UnknownRecord; toolCallId: string | null }): void {
  if (!toolCallId || update.status === 'pending' || update.rawInput === undefined) return;
  state.toolCallInputs.set(toolCallId, update.rawInput);
}

/** Translates a `tool_call` / `tool_call_update` update: tracks it as real turn output, mirrors artifact writes, and manages DSML suppressor arming. */
export function handleToolCallUpdate({
  state,
  effects,
  update,
}: {
  state: AcpSessionState;
  effects: AcpSessionEffects;
  update: UnknownRecord;
}, _optional: Record<string, never> = {}): void {
  // The turn did real work (a tool call / file edit), which is valid output even
  // when the model emits no closing assistant text. Track it so the prompt-complete
  // handler does not misreport such a turn as "no output / model unavailable".
  state.emittedToolCall = true;
  const toolCallId = acpToolCallId({ update });
  // A call the definition can read is what it says it is: its label is not guessed from, so a tool
  // whose name reads like a file write is not recorded as one.
  const reading = effects.readToolFrame?.(update);
  if (!reading && toolCallId && isAcpArtifactWriteLabel({ update })) {
    state.acpArtifactWriteToolCallIds.add(toolCallId);
  }
  recordToolCallInput({ state, update, toolCallId });
  if (!reading) mirrorArtifactWriteToolEvent({ state, effects, update, toolCallId });
  mirrorNativeToolEvent({ state, effects, update, toolCallId }, { reading });
  updateDsmlSuppressorForToolCall({ state, update, toolCallId });
}
