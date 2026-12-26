import { useCallback } from 'react';
import type { ChatAttachment, ChatMessage } from '@jini-ai/chat';
import { acceptedInputEvent, projectAcceptedInputEvents, type AcceptedChatInput } from '../../../../core/accepted-input.js';
import { isAwaitingAnswer } from '../../../../core/run-activity.js';
import type { ChatInputProvenance, ChatMessageOrigin } from '../../../../core/message-origin.js';
import type { UserTextRedaction } from '../../../../core/user-text-redaction.js';
import type { UseComposerResult } from '../../../hooks/useComposer.js';
import { findMidRunMessageRunId, isChatPaneQueueableBlocker, type ChatPaneSendBlocker } from '../rules.js';
import type { DeliverMidRunMessage, DeliverTypedAnswer, MidRunMessageDelivery, TypedAnswerDelivery } from '../types.js';
import { createChatLocalId } from './chat-pane-local-id.js';
import type { PanePrompt } from './chat-pane-prompt.hooks.js';
import { stopMark, type PaneEnvironment, type QueuedChatInput } from './chat-pane-state.hooks.js';

export interface PaneTurns {
  answerWaitingQuestion: ReturnType<typeof useAnswerWaitingQuestion>;
  sendIntoRunningTurn: ReturnType<typeof useSendIntoRunningTurn>;
  sendOrdinaryTurn: ReturnType<typeof useSendOrdinaryTurn>;
  sendTextTurn: ReturnType<typeof useSendTextTurn>;
}

type StopMark = ReturnType<typeof stopMark>;

export function usePaneTurns({ environment, prompt }: { environment: PaneEnvironment; prompt: PanePrompt }, _optional = {}): PaneTurns {
  const { recordAcceptedInput, restoreQueuedDraft, consumeDeliveredAttachments, sendComposerPrompt } = prompt;
  const enqueueTurn = useEnqueueTurn({ ...environment, recordAcceptedInput });
  const answerWaitingQuestion = useAnswerWaitingQuestion({ ...environment, enqueueTurn, recordAcceptedInput });
  const clearDeliveredDraft = useClearDeliveredDraft(environment);
  const retainAcceptedMidRunInput = useRetainAcceptedMidRunInput({ ...environment, recordAcceptedInput });
  const finishMidRunSend = useFinishMidRunSend({ ...environment, enqueueTurn, restoreQueuedDraft,
    retainAcceptedMidRunInput, clearDeliveredDraft, consumeDeliveredAttachments });
  const sendIntoRunningTurn = useSendIntoRunningTurn({ ...environment, finishMidRunSend });
  const sendOrdinaryTurn = useSendOrdinaryTurn({ ...environment, enqueueTurn, sendComposerPrompt, sendIntoRunningTurn });
  const sendTextTurn = useSendTextTurn({ ...environment, enqueueTurn, sendGuardedPrompt: prompt.sendGuardedPrompt });
  return { answerWaitingQuestion, sendIntoRunningTurn, sendOrdinaryTurn, sendTextTurn };
}

type QueuedComposerFiles = {
  latestComposerRef: PaneEnvironment['composerState']['latestComposerRef'];
  attachments: readonly ChatAttachment[];
  folders: UseComposerResult['folders'];
};

function moveQueuedComposerFiles({ latestComposerRef, attachments, folders }: QueuedComposerFiles): void {
  // MOVE: Take files out of the composer without rotating their batch: every queued message ships together.
  for (const attachment of attachments) latestComposerRef.current.composer.removeAttachment(attachment.path);
  for (const path of folders ?? []) latestComposerRef.current.composer.removeFolder({ path });
}

// Every queue path retains per-message receipts; appendQueuedTurn owns their one-turn delivery.
function useEnqueueTurn({ state, controllers, composerState, options, recordAcceptedInput }: PaneEnvironment & Pick<PanePrompt, 'recordAcceptedInput'>, _optional = {}) {
  const { queuedConversationIdRef, setQueuedInputs } = state;
  const { composer } = controllers;
  const { latestComposerRef } = composerState;
  return useCallback((
    { turn, inputs, origin, provenance, attachments = composer.attachments, afterStop, takeComposerFiles = true }: {
      turn: UserTextRedaction; inputs?: QueuedChatInput[]; provenance?: ChatInputProvenance | undefined; origin?: ChatMessageOrigin | undefined; attachments?: ChatAttachment[]; afterStop?: StopMark | undefined; takeComposerFiles?: boolean;
    }, _options = {},
  ) => {
    const accepted: QueuedChatInput[] = inputs ?? [newQueuedInput({ turn, attachments, folders: composer.folders ?? [] }, { origin, provenance, afterStop })];
    const sameConversation = queuedConversationIdRef.current === options.conversationId;
    queuedConversationIdRef.current = options.conversationId;
    if (takeComposerFiles) assignQueuedUploads(state, options.conversationId, accepted.at(-1)?.id);
    recordAcceptedInput({ inputs: accepted }, { preserveComposer: !takeComposerFiles });
    setQueuedInputs(queued => [...(sameConversation ? queued : []), ...accepted]);
    if (takeComposerFiles) moveQueuedComposerFiles({ latestComposerRef, attachments, folders: composer.folders });
  }, [composer.folders, composer.attachments, options.conversationId, recordAcceptedInput]);
}

function assignQueuedUploads({ activeUploadsRef, queuedUploadOwnersRef }: PaneEnvironment['state'],
  conversationId: string | null | undefined, inputId: string | undefined,
): void {
  if (inputId === undefined) return;
  for (const [controller, upload] of activeUploadsRef.current) {
    if (queuedUploadOwnersRef.current.has(controller)) continue;
    queuedUploadOwnersRef.current.set(controller, inputId);
    upload.assignOwner({ conversationId: conversationId ?? null, inputId });
  }
}

function useAnswerWaitingQuestion({ state, composerState, enqueueTurn, recordAcceptedInput }: PaneEnvironment & Pick<PanePrompt, 'recordAcceptedInput'> & {
  enqueueTurn: ReturnType<typeof useEnqueueTurn>;
}, _optional = {}) {
  const { guard, typedAnswerGenerationRef, deliveringTypedAnswerRef, mountedRef, setTypedAnswerNotice, answeredQuestionIdRef } = state;
  const { latestComposerRef } = composerState;
  return useCallback(async (
    { deliver, questionId, text, origin, provenance }: { deliver: DeliverTypedAnswer; questionId: string; text: string; origin: ChatMessageOrigin; provenance?: ChatInputProvenance | undefined },
  ) => {
    const safeText = guard.redactText(text);
    const afterStop = stopMark(state);
    const generation = typedAnswerGenerationRef.current;
    const submittedDraft = latestComposerRef.current.draft;
    deliveringTypedAnswerRef.current = true;
    const outcome = await deliverTypedAnswerSafely({ deliver, text: safeText });
    deliveringTypedAnswerRef.current = false;
    if (!mountedRef.current || generation !== typedAnswerGenerationRef.current) return;
    if (outcome === 'failed') {
      setTypedAnswerNotice(outcome);
      return;
    }
    if (outcome === 'not-pending') {
      // MOVE: A definitive refusal accepted no answer; the existing queue owns one normal-send fallback.
      enqueueTurn({ turn: guard.redact({ text: safeText }, {}), origin, provenance, attachments: [], afterStop });
    } else {
      recordAcceptedInput({ inputs: [{ id: `answer:${questionId}`, text: safeText, ...personOrigin({ origin }), ...provenance }],
        bubble: { text: safeText, toolUseId: questionId } });
    }
    answeredQuestionIdRef.current = questionId;
    // The textarea stays editable during delivery: clear only the text that went out, never a
    // correction or next message typed while the host answered.
    if (latestComposerRef.current.draft === submittedDraft) latestComposerRef.current.composer.setDraft('');
  }, [enqueueTurn, guard.redact, guard.redactText, recordAcceptedInput]);
}

function useClearDeliveredDraft({ composerState }: PaneEnvironment, _optional = {}) {
  const { latestComposerRef } = composerState;
  return useCallback((
    { inputs, submittedDraft }: { inputs: AcceptedChatInput[] | undefined; submittedDraft: string }, _options = {},
  ) => {
    if (inputs === undefined && latestComposerRef.current.draft === submittedDraft) latestComposerRef.current.composer.setDraft('');
  }, []);
}

/** HTTP acceptance retains fallback ownership; only an actual consumption receipt removes it. */
function useRetainAcceptedMidRunInput({ options, state, recordAcceptedInput }: PaneEnvironment & Pick<PanePrompt, 'recordAcceptedInput'>, _optional = {}) {
  const { queuedConversationIdRef, setQueuedInputs } = state;
  return useCallback((
    { outcome, inputs, turn, origin, provenance, attachments, afterInputId, atEventCount, afterStop }: {
      origin: ChatMessageOrigin | undefined;
      provenance?: ChatInputProvenance | undefined;
      afterStop?: StopMark | undefined;
      outcome: 'delivered' | { readonly delivery: 'delivered'; readonly id: string };
      inputs: QueuedChatInput[] | undefined; turn: UserTextRedaction;
      attachments: ChatAttachment[]; afterInputId: string | undefined; atEventCount: number;
    }, _options = {},
  ) => {
    const accepted = inputs ?? [{ id: createChatLocalId({}), text: turn.text, attachments, ...personOrigin({ origin }), ...provenance, ...afterStop,
      ...(turn.secretRedacted ? { secretRedaction: { secretRedacted: true as const, count: turn.count } } : {}) }];
    const id = typeof outcome === 'object' ? outcome.id : accepted[0]!.id;
    // A known HTTP id is already authoritative. Do not let equal text reconcile an unrelated
    // wire receipt into this bubble; legacy hosts alone still need optimistic reconciliation.
    const retained = accepted.map((input, index) => ({ ...input,
      ...(index === 0 ? { id, aliases: [...(input.aliases ?? []), input.id] } : {}),
      liveMessageId: id, deliveryState: 'queued' as const,
    }));
    queuedConversationIdRef.current = options.conversationId;
    // The reservation kept these inputs recoverable through the asynchronous delivery.
    const replaced = new Set(inputs?.map(input => input.id));
    setQueuedInputs(queued => [...queued.filter(input => !replaced.has(input.id)), ...retained]);
    recordAcceptedInput({ inputs: retained,
      bubble: { text: turn.text, atEventCount, ...(afterInputId === undefined ? {} : { afterInputId }) } },
    typeof outcome === 'object' ? { receipt: 'accepted' } : {});
  }, [options.conversationId, recordAcceptedInput]);
}

function useFinishMidRunSend({ state, restoreQueuedDraft, retainAcceptedMidRunInput, clearDeliveredDraft, consumeDeliveredAttachments, enqueueTurn }: PaneEnvironment
  & Pick<PanePrompt, 'restoreQueuedDraft' | 'consumeDeliveredAttachments'> & {
    retainAcceptedMidRunInput: ReturnType<typeof useRetainAcceptedMidRunInput>;
    clearDeliveredDraft: ReturnType<typeof useClearDeliveredDraft>;
    enqueueTurn: ReturnType<typeof useEnqueueTurn>;
  }, _optional = {}) {
  const { setTypedAnswerNotice } = state;
  return useCallback((
    { outcome, inputs, turn, origin, provenance, attachments, afterInputId, submittedDraft, atEventCount, restoreToDraft, afterStop }: {
      origin: ChatMessageOrigin | undefined;
      provenance?: ChatInputProvenance | undefined;
      afterStop?: StopMark | undefined;
      outcome: MidRunMessageDelivery; inputs: QueuedChatInput[] | undefined; turn: UserTextRedaction;
      attachments: ChatAttachment[]; afterInputId: string | undefined; submittedDraft: string; atEventCount: number; restoreToDraft: (() => void) | undefined;
    }, _options = {},
  ) => {
    if (outcome === 'failed') {
      if (inputs && !restoreToDraft) throw new Error('Queued turn was not accepted.');
      restoreToDraft?.();
      restoreQueuedDraft({ inputs, text: turn.text, attachments });
      setTypedAnswerNotice('failed');
      return;
    }
    if (isDeliveredMidRun(outcome)) {
      retainAcceptedMidRunInput({ outcome, inputs, turn, origin, provenance, attachments, afterInputId, atEventCount, afterStop });
      clearDeliveredDraft({ inputs, submittedDraft });
      consumeDeliveredAttachments({ attachments, queued: inputs !== undefined });
      return;
    }
    if (inputs === undefined) enqueueTurn({ turn, origin, provenance, attachments, afterStop });
    clearDeliveredDraft({ inputs, submittedDraft });
  }, [enqueueTurn, retainAcceptedMidRunInput, clearDeliveredDraft, consumeDeliveredAttachments, restoreQueuedDraft]);
}

function isDeliveredMidRun(outcome: MidRunMessageDelivery): outcome is Extract<MidRunMessageDelivery, 'delivered' | object> {
  return outcome === 'delivered' || typeof outcome === 'object';
}

// A failed steer retains its draft so retry cannot silently turn into a new run.
function useSendIntoRunningTurn({ state, controllers, composerState, finishMidRunSend }: PaneEnvironment & {
  finishMidRunSend: ReturnType<typeof useFinishMidRunSend>;
}, _optional = {}) {
  const { typedAnswerGenerationRef, deliveringTypedAnswerRef, mountedRef } = state;
  const { composer, conversation } = controllers;
  const { latestComposerRef } = composerState;
  return useCallback(async (
    { deliver, runId, turn, inputs, origin, provenance, attachments = composer.attachments, retireFromStorage, restoreToDraft, afterStop }: {
      deliver: DeliverMidRunMessage; runId: string; turn: UserTextRedaction; inputs?: QueuedChatInput[]; provenance?: ChatInputProvenance | undefined; origin?: ChatMessageOrigin; attachments?: ChatAttachment[]; retireFromStorage?: () => void; restoreToDraft?: () => void; afterStop?: StopMark;
    },
    _options = {},
  ) => {
    const submittedDraft = latestComposerRef.current.draft;
    const priorEvents = conversation.messages.at(-1)?.events ?? [];
    const afterInputId = projectAcceptedInputEvents({ events: priorEvents }).flatMap(event => {
      const input = acceptedInputEvent({ event });
      return input ? [input.data.id] : [];
    }).at(-1);
    const generation = typedAnswerGenerationRef.current;
    deliveringTypedAnswerRef.current = true;
    const outcome = await deliverMidRunMessageSafely({ deliver, runId, text: turn.text,
      ...(attachments.length ? { attachments } : {}),
    });
    deliveringTypedAnswerRef.current = false;
    if (isDeliveredMidRun(outcome)) retireFromStorage?.();
    if (!mountedRef.current || generation !== typedAnswerGenerationRef.current) return;
    // The reply may stream before HTTP 202 resolves. Anchor the bubble to send time, not response time.
    finishMidRunSend({ outcome, inputs, turn, origin, provenance, attachments, afterInputId, submittedDraft, atEventCount: priorEvents.length, restoreToDraft, afterStop });
  }, [composer, conversation, finishMidRunSend]);
}

function useSendTextTurn({ state, composerState, enqueueTurn, sendGuardedPrompt }: PaneEnvironment &
  Pick<PanePrompt, 'sendGuardedPrompt'> & { enqueueTurn: ReturnType<typeof useEnqueueTurn> }) {
  const { guard, startingPromptRef } = state;
  const { sendBlocker } = composerState;
  return useCallback(async (text: string) => {
    const prompt = text.trim();
    if (!prompt) throw new Error('cannot send: the prompt is empty');
    if (startingPromptRef.current) throw new Error('Another message is still being sent. Retry when it settles.');
    const redaction = guard.redact({ text: prompt }, {});
    const input = newQueuedInput({ turn: redaction, attachments: [], folders: [] }, { origin: 'programmatic', afterStop: stopMark(state) });
    if (isChatPaneQueueableBlocker({ blocker: sendBlocker })) {
      enqueueTurn({ turn: redaction, inputs: [{ ...input, preserveComposer: true }], takeComposerFiles: false });
    } else {
      await sendGuardedPrompt({ redaction, inputs: [input], attachments: [], folders: [], preserveComposer: true, onTransportAccepted: () => {} });
    }
  }, [state, guard.redact, enqueueTurn, sendBlocker, sendGuardedPrompt]);
}

// The ordinary next turn steers into a running run, waits in the queue, or sends immediately.
function useSendOrdinaryTurn({ state, options, controllers, composerState, queue, sendComposerPrompt, sendIntoRunningTurn, enqueueTurn }: PaneEnvironment
  & Pick<PanePrompt, 'sendComposerPrompt'> & {
    sendIntoRunningTurn: ReturnType<typeof useSendIntoRunningTurn>;
    enqueueTurn: ReturnType<typeof useEnqueueTurn>;
  }, _optional = {}) {
  const { guard, activeUploadsRef, attachmentError, queuedForLiveDeliveryRef } = state;
  const { sendBlocker, canSend } = composerState;
  const { queuedTurn, queuedInputs } = queue;
  const { conversation, composer } = controllers;
  return useCallback(async (prompt: string, { origin, provenance }: { origin: ChatMessageOrigin; provenance?: ChatInputProvenance | undefined }) => {
    if (!isChatPaneQueueableBlocker({ blocker: sendBlocker })) {
      if (canSend) await sendComposerPrompt(prompt, { origin, provenance });
      return;
    }
    const turn = guard.redact({ text: prompt }, {});
    const afterStop = stopMark(state);
    const uploadPending = activeUploadsRef.current.size > 0 || attachmentError !== null;
    // Retry live delivery after the human gate settles, using the same queue as pending uploads.
    if (waitingForLiveInput({ uploadPending, messages: conversation.messages })) {
      queuedForLiveDeliveryRef.current = queuedTurn === null || queuedForLiveDeliveryRef.current;
    }
    const target = steerableMidRunTarget({
      uploadPending,
      composer,
      queuedInputs,
      deliver: options.deliverMidRunMessage,
      blocker: sendBlocker,
      messages: conversation.messages,
    });
    if (target !== null) {
      await sendIntoRunningTurn({ ...target, turn, origin, provenance, afterStop });
      return;
    }
    // MOVE: Queue owns the staged attachments before clearing the draft, so neither can be lost.
    enqueueTurn({ turn, origin, provenance, afterStop });
    composer.setDraft('');
  }, [
    canSend,
    attachmentError,
    composer,
    conversation.messages,
    enqueueTurn,
    options.deliverMidRunMessage,
    queuedTurn,
    queuedInputs,
    sendBlocker,
    sendIntoRunningTurn,
    sendComposerPrompt,
    guard.redact,
  ]);
}

/**
 * Hands one typed answer to the host. A throw counts as `'failed'`: the host could not say whether
 * anything was waiting, and the one outcome that must never follow is queueing the text as a new run.
 *
 * @complexity O(1) plus the host's own request.
 */
async function deliverTypedAnswerSafely(
  { deliver, text }: { deliver: DeliverTypedAnswer; text: string },
): Promise<TypedAnswerDelivery> {
  try {
    return await deliver({ text });
  } catch {
    return 'failed';
  }
}

/**
 * Hands one mid-run message to the host. A throw counts as `'failed'`: retain the draft because
 * the host could not establish delivery, rather than starting another run on a network failure.
 *
 * @complexity O(1) plus the host's own request.
 */
async function deliverMidRunMessageSafely(
  { deliver, ...input }: { deliver: DeliverMidRunMessage } & Parameters<DeliverMidRunMessage>[0],
): Promise<MidRunMessageDelivery> {
  try {
    return await deliver(input);
  } catch {
    return 'failed';
  }
}

/** Hold new input until its uploads or human gate settle; the existing queue owns the retry.
 * @complexity O(e) in the newest message's events, with no I/O.
 */
function waitingForLiveInput(
  { uploadPending, messages }: { uploadPending: boolean; messages: readonly ChatMessage[] }, _options = {},
): boolean {
  return uploadPending || isAwaitingAnswer({ events: messages.at(-1)?.events });
}

/**
 * The host delivery and live run a send can go INTO instead of queueing behind, or `null` when the
 * host offers no mid-run delivery or no run can take it ({@link findMidRunMessageRunId}).
 *
 * @complexity O(e) in the newest message's events.
 */
export function findMidRunTarget(
  { deliver, blocker, messages }: {
    deliver: DeliverMidRunMessage | undefined;
    blocker: ChatPaneSendBlocker | null;
    messages: readonly ChatMessage[];
  },
): { deliver: DeliverMidRunMessage; runId: string } | null {
  if (deliver === undefined) return null;
  const runId = findMidRunMessageRunId({ blocker, messages });
  return runId === null ? null : { deliver, runId };
}

/** Records store an origin only when it is the person's; every reader takes absence as code. */
function personOrigin({ origin }: { origin: ChatMessageOrigin | undefined }, _options = {}): { origin?: 'composer' } {
  return origin === 'composer' ? { origin } : {};
}

/** A fresh queued input for one redacted turn; the secret-redaction flag travels with it. */
function newQueuedInput(
  { turn, attachments, folders }: { turn: UserTextRedaction; attachments: ChatAttachment[]; folders: string[] },
  { origin, provenance, afterStop }: { origin?: ChatMessageOrigin | undefined; provenance?: ChatInputProvenance | undefined; afterStop?: StopMark | undefined } = {},
): QueuedChatInput {
  return { id: createChatLocalId({}), text: turn.text, attachments, folders, ...personOrigin({ origin }), ...provenance, ...afterStop,
    ...(turn.secretRedacted ? { secretRedaction: { secretRedacted: true as const, count: turn.count } } : {}) };
}

/** The running run a new turn can steer into, or null when it must go through the queue. */
function steerableMidRunTarget(
  { uploadPending, composer, queuedInputs, deliver, blocker, messages }: {
    uploadPending: boolean;
    composer: UseComposerResult;
    queuedInputs: readonly QueuedChatInput[];
    deliver: DeliverMidRunMessage | undefined;
    blocker: ChatPaneSendBlocker | null;
    messages: readonly ChatMessage[];
  },
  _options = {},
): { deliver: DeliverMidRunMessage; runId: string } | null {
  // MOVE: The existing queue owns its files; a later steer must join it to preserve send order.
  // Folder context is attached on ordinary run start; live messages have no such envelope.
  return uploadPending || composer.folders?.length || queuedInputs.some(input => input.liveMessageId === undefined) ? null : findMidRunTarget({
    deliver,
    blocker,
    messages,
  });
}

/** The question this send answers, or null; folder context and an already-answered question send normally. */
