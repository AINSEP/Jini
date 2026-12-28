/** Framework-free output ports for one AG-UI delivery segment. The host owns HTTP. */
import { EventType, type AGUIEvent, type Interrupt } from '@ag-ui/core';
import { closeAgUiRun, createAgUiTranslationState, translateAgentEventToAgUi,
  type AgUiEvent, type CustomEventNames, type EventIdGenerator } from './event-projection.js';
import { confirmationInterrupt } from './resume.js';
import { readApprovalCardRequest, type ApprovalCardRequest } from './approval-cards.js';

export { confirmationChoiceInterrupt, createConfirmationDelivery } from './confirmation-delivery.js';

interface AgUiSseEncoder {
  getContentType(): string;
  encodeSSE(event: AGUIEvent): string;
}

export interface AgUiSseWriter {
  readonly contentType: string;
  writeEvent(required: { event: AGUIEvent }, optional?: Record<string, never>): void;
}

/** Bind the official SSE encoder to an injected sink without adding named SSE events. */
export function createAgUiSseWriter(
  { encoder, write }: { encoder: AgUiSseEncoder; write: (required: { chunk: string }, optional: Record<string, never>) => void },
  _optional: Record<string, never> = {},
): AgUiSseWriter {
  return {
    contentType: encoder.getContentType(),
    writeEvent({ event }, _optional = {}): void { write({ chunk: encoder.encodeSSE(event) }, {}); },
  };
}

type AgUiSegmentOutcome = { kind: 'ok'; reason: string } | { kind: 'error'; message: string; code?: string };
interface AgUiTextSegment {
  start(required: Record<string, never>, optional?: Record<string, never>): void;
  text(required: { delta: string }, optional?: Record<string, never>): void;
  custom(required: { name: string; value: unknown }, optional?: Record<string, never>): void;
  toolCall(required: { toolCallId: string; toolCallName: string; args: string }, optional?: Record<string, never>): void;
  finish(required: { outcome: AgUiSegmentOutcome }, optional?: Record<string, never>): void;
  interrupt(required: { interrupt: Interrupt }, optional?: Record<string, never>): void;
  approval(required: { card: ApprovalCardRequest }, optional?: Record<string, never>): void;
  settle(required: Record<string, never>, optional?: Record<string, never>): void;
}

interface TextSegmentInput {
  threadId: string;
  runId: string;
  ids: EventIdGenerator;
  customEventNames: CustomEventNames;
  writeEvent: (required: { event: AgUiEvent }, optional: Record<string, never>) => void;
  copy: { noReply: string; interrupted: string };
}

function finishEvent({ outcome, visible, required }: {
  outcome: AgUiSegmentOutcome; visible: boolean; required: TextSegmentInput;
}): AgUiEvent {
  if (outcome.kind === 'error') {
    return { type: EventType.RUN_ERROR, message: outcome.message, ...(outcome.code ? { code: outcome.code } : {}) };
  }
  if (!visible) return { type: EventType.RUN_ERROR, message: required.copy.noReply, code: 'NO_REPLY' };
  return { type: EventType.RUN_FINISHED, threadId: required.threadId, runId: required.runId, result: { reason: outcome.reason } };
}

function approvalEvent({ request, threadId, runId }: { request: ApprovalCardRequest; threadId: string; runId: string }): AgUiEvent {
  const card = readApprovalCardRequest({ value: request });
  if (!card) throw new TypeError('Cannot emit an approval card with invalid targets or choices');
  // One terminal interrupt owns the whole card, so a partial answer cannot resume the turn.
  return confirmationInterrupt({ threadId, runId, interrupt: { id: card.id, reason: 'confirmation', metadata: { approvalCard: card } } });
}

/** Emit one ordered text/tool segment with at most one terminal and no whitespace-only success. */
export function createAgUiTextSegment(
  required: TextSegmentInput, { parentRunId }: { parentRunId?: string } = {},
): AgUiTextSegment {
  const { threadId, runId, ids, customEventNames, writeEvent, copy } = required;
  const state = createAgUiTranslationState({ ids, customEventNames });
  let terminal = false;
  let started = false;
  let visible = false;
  let leading = '';
  const emit = (events: AgUiEvent[]): void => { for (const event of events) writeEvent({ event }, {}); };
  const terminate = (event: AgUiEvent): void => {
    if (terminal) return;
    terminal = true;
    emit([...closeAgUiRun({ state }), event]);
  };
  return {
    start(_required, _optional = {}): void {
      if (started || terminal) return;
      started = true;
      writeEvent({ event: { type: EventType.RUN_STARTED, threadId, runId, ...(parentRunId === undefined ? {} : { parentRunId }) } }, {});
    },
    text({ delta }, _optional = {}): void {
      if (terminal) return;
      if (!visible && !delta.trim()) { leading += delta; return; }
      const text = leading + delta;
      leading = '';
      visible = true;
      emit(translateAgentEventToAgUi({ event: { kind: 'text', text }, state }));
    },
    custom({ name, value }, _optional = {}): void {
      if (!terminal) writeEvent({ event: { type: EventType.CUSTOM, name, value } }, {});
    },
    toolCall({ toolCallId, toolCallName, args }, _optional = {}): void {
      if (terminal) return;
      const parentMessageId = state.openTextMessageId;
      emit([{ type: EventType.TOOL_CALL_START, toolCallId, toolCallName, ...(parentMessageId ? { parentMessageId } : {}) },
        { type: EventType.TOOL_CALL_ARGS, toolCallId, delta: args }, { type: EventType.TOOL_CALL_END, toolCallId }]);
    },
    finish({ outcome }, _optional = {}): void { terminate(finishEvent({ outcome, visible, required })); },
    interrupt({ interrupt }, _optional = {}): void { terminate(confirmationInterrupt({ threadId, runId, interrupt })); },
    approval({ card: request }, _optional = {}): void {
      if (!terminal) terminate(approvalEvent({ request, threadId, runId }));
    },
    settle(_required, _optional = {}): void { terminate({ type: EventType.RUN_ERROR, message: copy.interrupted, code: 'INTERRUPTED' }); },
  };
}
