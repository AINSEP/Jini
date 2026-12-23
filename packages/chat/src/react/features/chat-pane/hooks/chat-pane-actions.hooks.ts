import { useCallback, useEffect } from 'react';
import type { ChatMessage } from '@jini-ai/chat';
import { joinMessageOrigins, type ChatMessageOrigin } from '../../../../core/message-origin.js';
import type { UseComposerResult } from '../../../hooks/useComposer.js';
import type { UseConversationResult } from '../../../hooks/useConversation.js';
import { findAwaitedTypedAnswerId, isChatPaneQueueableBlocker, type ChatPaneSendBlocker } from '../rules.js';
import type { DeliverMidRunMessage, DeliverTypedAnswer } from '../types.js';
import { createChatLocalId } from './chat-pane-local-id.js';
import type { PanePrompt } from './chat-pane-prompt.hooks.js';
import type { PaneEnvironment, QueuedChatInput } from './chat-pane-state.hooks.js';
import { findMidRunTarget, type PaneTurns } from './chat-pane-turns.hooks.js';
import type { UseChatPaneResult } from './useChatPane.hooks.js';

type PaneActions = Pick<UseChatPaneResult, 'send' | 'retrySend' | 'sendAsNewMessage' | 'interruptSend' | 'cancelQueued' | 'cancelQueuedMessage' | 'reset'>;

export function usePaneActions({ environment, prompt, turns }: {
  environment: PaneEnvironment; prompt: PanePrompt; turns: PaneTurns;
}, _optional = {}): PaneActions {
  const { queueActions, sendGuardedPrompt, discardQueuedUploads } = prompt;
  const { answerWaitingQuestion, sendOrdinaryTurn, sendIntoRunningTurn } = turns;
  const send = usePaneSend({ ...environment, queueActions, answerWaitingQuestion, sendOrdinaryTurn });
  const { retrySend, sendAsNewMessage, interruptSend } = useRetryAndNewMessage({ ...environment, send, queueActions, sendGuardedPrompt, sendOrdinaryTurn });
  const cancelQueued = useCancelQueued({ ...environment, queueActions, discardQueuedUploads });
  const cancelQueuedMessage = queueActions.remove;
  useQueuedFlushEffect({ ...environment, cancelQueued, queueActions, sendGuardedPrompt, sendIntoRunningTurn });
  const reset = usePaneReset({ ...environment, queueActions });
  return { send, retrySend, sendAsNewMessage, interruptSend, cancelQueued, cancelQueuedMessage, reset };
}

function usePaneSend({ options, state, controllers, composerState, queueActions, sendOrdinaryTurn, answerWaitingQuestion }: PaneEnvironment
  & Pick<PanePrompt, 'queueActions'> & Pick<PaneTurns, 'sendOrdinaryTurn' | 'answerWaitingQuestion'>, _optional = {}): UseChatPaneResult['send'] {
  const { activeUploadsRef, deliveringTypedAnswerRef, startingPromptRef, submittedComposerRef,
    setTypedAnswerNotice, guard, answeredQuestionIdRef } = state;
  const { composer, conversation } = controllers;
  const { sendBlocker } = composerState;
  return useCallback(async () => {
    const uploadingWhileStreaming = conversation.isStreaming && activeUploadsRef.current.size > 0;
    const prompt = composer.draft.trim();
    if (queueActions.isReserved() || !prompt || composerDeliveryBlocked({ delivering: deliveringTypedAnswerRef.current, starting: startingPromptRef.current, composer, submitted: submittedComposerRef.current })) return;
    setTypedAnswerNotice(null);
    guard.clearNotice();
    const origin = readComposerOrigin({ composer });
    // Until upload completes, an empty attachment list is not evidence of a text-only answer.
    if (uploadingWhileStreaming) {
      await sendOrdinaryTurn(prompt, { origin });
      return;
    }
    const typedAnswer = unansweredTypedAnswerTarget({
      composer,
      deliver: options.deliverTypedAnswer,
      blocker: sendBlocker,
      messages: conversation.messages,
      answeredQuestionId: answeredQuestionIdRef.current,
    });
    if (typedAnswer !== null) {
      await answerWaitingQuestion({ ...typedAnswer, text: prompt, origin });
      return;
    }
    await sendOrdinaryTurn(prompt, { origin });
  }, [
    answerWaitingQuestion,
    composer,
    conversation.isStreaming,
    conversation.messages,
    guard.clearNotice,
    options.deliverTypedAnswer,
    sendBlocker,
    sendOrdinaryTurn,
    queueActions,
  ]);
}

function useRetryAndNewMessage({ state, controllers, composerState, send, queueActions, sendGuardedPrompt, sendOrdinaryTurn }: PaneEnvironment
  & Pick<PanePrompt, 'queueActions' | 'sendGuardedPrompt'> & Pick<PaneTurns, 'sendOrdinaryTurn'> & Pick<UseChatPaneResult, 'send'>, _optional = {}): Pick<UseChatPaneResult, 'retrySend' | 'sendAsNewMessage' | 'interruptSend'> {
  const { composer } = controllers;
  const { latestComposerRef, sendBlocker } = composerState;
  const { refusedSendRef, startingPromptRef, deliveringTypedAnswerRef, submittedComposerRef, setTypedAnswerNotice, guard } = state;
  const retrySend = useCallback(async () => {
    const refused = refusedSendRef.current;
    if (refused === null || latestComposerRef.current.draft === refused.draft) {
      await send();
      return;
    }
    if (queueActions.isReserved() || sendBlocker !== null || startingPromptRef.current) return;
    const origin = joinMessageOrigins({ origins: [refused.origin,
      ...(latestComposerRef.current.draft ? [readComposerOrigin({ composer: latestComposerRef.current.composer })] : [])] });
    await sendGuardedPrompt({ redaction: refused.redaction, origin, attachments: refused.attachments, composerDraft: refused.draft, folders: refused.folders });
  }, [send, sendBlocker, sendGuardedPrompt, queueActions]);

  const sendAsNewMessage = useCallback(async () => {
    const prompt = composer.draft.trim();
    if (queueActions.isReserved() || !prompt || composerDeliveryBlocked({ delivering: deliveringTypedAnswerRef.current, starting: startingPromptRef.current, composer, submitted: submittedComposerRef.current })) return;
    setTypedAnswerNotice(null);
    guard.clearNotice();
    await sendOrdinaryTurn(prompt, { origin: readComposerOrigin({ composer }) });
  }, [composer, guard.clearNotice, sendOrdinaryTurn, queueActions]);

  // A send shortcut must honor the same mid-run delivery contract as the Send button.
  // Unsupported agents wait behind the current reply; explicit Stop and queued Send now cancel it.
  const interruptSend = useCallback(() => { void send(); }, [send]);
  return { retrySend, sendAsNewMessage, interruptSend };
}

function useCancelQueued({ state, queueActions, discardQueuedUploads }: PaneEnvironment & Pick<PanePrompt, 'queueActions' | 'discardQueuedUploads'>, _optional = {}): UseChatPaneResult['cancelQueued'] {
  const { submittedComposerRef, queuedForLiveDeliveryRef, queuedConversationIdRef, setQueuedInputs } = state;
  return useCallback(() => {
    queueActions.reset();
    submittedComposerRef.current = null;
    queuedForLiveDeliveryRef.current = false;
    queuedConversationIdRef.current = undefined;
    discardQueuedUploads({});
    setQueuedInputs([]);
  }, [discardQueuedUploads, queueActions.reset]);
}

function useQueuedFlushEffect({ options, state, controllers, composerState, queue, cancelQueued, queueActions, sendGuardedPrompt, sendIntoRunningTurn }: PaneEnvironment
  & Pick<PanePrompt, 'queueActions' | 'sendGuardedPrompt'> & Pick<PaneTurns, 'sendIntoRunningTurn'> & Pick<UseChatPaneResult, 'cancelQueued'>, _optional = {}): void {
  const { queuedTurn, automaticInputs: queuedInputs } = queue;
  const { queuedForLiveDeliveryRef, queuedConversationIdRef, startingPromptRef, activeUploadCount, attachmentError, setQueuedInputs } = state;
  const { conversation } = controllers;
  const { sendBlocker } = composerState;
  // Upload-waiting sends can steer once the image arrives. Other queued turns wait for a fully
  // clear blocker. Clear the slot before awaiting so re-renders cannot send it twice.
  useEffect(() => {
    if (queuedTurn === null) {
      queuedForLiveDeliveryRef.current = false;
      return;
    }
    if (queuedConversationIdRef.current !== options.conversationId) {
      // The conversation changed while this prompt waited behind a streaming run — sending it now
      // would post it into a conversation the user never saw it queued against. Drop it instead
      // (same as `cancelQueued`) rather than misrouting it.
      cancelQueued();
      return;
    }
    if (queueActions.isReserved() || startingPromptRef.current || uploadsBlockFlush({ activeUploadCount, attachmentError })) return;
    const target = queuedMidRunTarget({
      liveDelivery: queuedForLiveDeliveryRef.current,
      queuedInputs,
      deliver: options.deliverMidRunMessage,
      blocker: sendBlocker,
      messages: conversation.messages,
    });
    if (target === null && waitingToFlush({ blocker: sendBlocker, queuedInputs, conversation })) return;
    const releaseFlush = queueActions.beginFlush();
    if (releaseFlush === null) return;
    queuedForLiveDeliveryRef.current = false;
    const inputs = queuedInputs;
    const attachments = inputs.flatMap(input => input.attachments);
    setQueuedInputs(current => current.filter(input => input.restored));
    if (target !== null) {
      void sendIntoRunningTurn({ ...target, turn: queuedTurn, inputs, attachments }).finally(releaseFlush);
      return;
    }
    void sendGuardedPrompt({ redaction: queuedTurn, inputs, attachments }).finally(releaseFlush);
  }, [activeUploadCount, attachmentError, cancelQueued, queuedInputs, conversation.messages,
    options.conversationId, options.deliverMidRunMessage, queuedTurn, sendBlocker, sendGuardedPrompt, sendIntoRunningTurn, queueActions]);
}

function usePaneReset({ options, state, controllers, queueActions }: PaneEnvironment & Pick<PanePrompt, 'queueActions'>, _optional = {}): UseChatPaneResult['reset'] {
  const { guard, submittedComposerRef, attachmentGenerationRef, attachmentBatchIdRef, activeUploadsRef,
    setActiveUploadCount, setAttachmentError, setTypedAnswerNotice, typedAnswerGenerationRef, queuedConversationIdRef,
    queuedForLiveDeliveryRef, queuedUploadOwnersRef, setQueuedInputs, refusedSendRef } = state;
  const { conversation, composer } = controllers;
  return useCallback(() => {
    queueActions.reset();
    submittedComposerRef.current = null;
    attachmentGenerationRef.current += 1;
    attachmentBatchIdRef.current = createChatLocalId({});
    for (const controller of activeUploadsRef.current.keys()) controller.abort();
    activeUploadsRef.current.clear();
    setActiveUploadCount(0);
    conversation.cancel();
    conversation.setMessages(options.initialMessages ?? []);
    composer.reset();
    setAttachmentError(null);
    setTypedAnswerNotice(null);
    guard.clearNotice();
    typedAnswerGenerationRef.current += 1;
    // Without this, a prompt queued behind a streaming run survives `reset()` and — once
    // `conversation.cancel()` above clears the streaming blocker — the flush effect fires it into
    // the just-reset conversation instead of discarding it like the rest of this turn's state.
    queuedConversationIdRef.current = undefined;
    queuedForLiveDeliveryRef.current = false;
    queuedUploadOwnersRef.current.clear();
    setQueuedInputs([]);
    refusedSendRef.current = null;
  }, [composer, conversation, guard.clearNotice, options.initialMessages, queueActions.reset]);
}

/** A host-made controller that records no origin cannot vouch for its draft. */
function readComposerOrigin({ composer }: { composer: UseComposerResult }, _options = {}): ChatMessageOrigin {
  return composer.readDraftOrigin?.() ?? 'programmatic';
}

/** The conversation copies run events onto its messages one effect after streaming stops, so a
 * consumed receipt can still be missing from the transcript when the send blocker clears. A
 * live-accepted copy therefore waits until the run's own message reaches a terminal status. */
function awaitingRunReceipts({ inputs, messages }: { inputs: QueuedChatInput[]; messages: readonly ChatMessage[] }): boolean {
  if (!inputs.some(input => input.liveMessageId !== undefined)) return false;
  const status = messages.at(-1)?.runStatus;
  return status === 'queued' || status === 'running';
}

/** History hydration can replace a controller without an edit. Compare the accepted empty draft
 * and staged files so holding Enter cannot requeue an attachment-only submission on that render. */
function isRepeatedComposerSubmission(
  { composer, submitted }: { composer: UseComposerResult; submitted: UseComposerResult | null }, _options = {},
): boolean {
  return submitted === composer || (submitted !== null && composer.draft.trim() === '' && submitted.attachments === composer.attachments && submitted.folders === composer.folders);
}

function composerDeliveryBlocked(
  { delivering, starting, composer, submitted }: {
    delivering: boolean; starting: boolean; composer: UseComposerResult; submitted: UseComposerResult | null;
  }, _options = {},
): boolean {
  return delivering || starting || isRepeatedComposerSubmission({ composer, submitted });
}

/**
 * The host's typed-answer delivery and the id of the question it answers when this send answers
 * the question the run is waiting on, else `null`. The awaited question's id comes back with the deliverer — a typed answer
 * therefore always carries the id of the question it answers.
 *
 * @complexity O(m) over the messages scanned for the open question.
 */
function findTypedAnswerTarget(
  { deliver, blocker, attachmentCount, messages }: {
    deliver: DeliverTypedAnswer | undefined;
    blocker: ChatPaneSendBlocker | null;
    attachmentCount: number;
    messages: readonly ChatMessage[];
  },
): { deliver: DeliverTypedAnswer; questionId: string } | null {
  if (deliver === undefined || !isChatPaneQueueableBlocker({ blocker }) || attachmentCount !== 0) return null;
  const questionId = findAwaitedTypedAnswerId({ messages, toolName: deliver.toolName });
  return questionId === null ? null : { deliver, questionId };
}

export function queuedActionsDisabled({ sendBlocker, activeUploadCount, attachmentError, queueActions }: {
  sendBlocker: ChatPaneSendBlocker | null; activeUploadCount: number; attachmentError: Error | null; queueActions: PanePrompt['queueActions'];
}, _optional = {}): boolean {
  return !((sendBlocker === null || isChatPaneQueueableBlocker({ blocker: sendBlocker }))
    && activeUploadCount === 0 && attachmentError === null) || queueActions.busyId !== null;
}

function uploadsBlockFlush({ activeUploadCount, attachmentError }: { activeUploadCount: number; attachmentError: Error | null }, _optional = {}): boolean {
  return activeUploadCount > 0 || attachmentError !== null;
}

function waitingToFlush({ blocker, queuedInputs, conversation }: {
  blocker: ChatPaneSendBlocker | null; queuedInputs: QueuedChatInput[]; conversation: UseConversationResult;
}, _optional = {}): boolean {
  return blocker !== null || awaitingRunReceipts({ inputs: queuedInputs, messages: conversation.messages });
}

function unansweredTypedAnswerTarget(
  { composer, deliver, blocker, messages, answeredQuestionId }: {
    composer: UseComposerResult;
    deliver: DeliverTypedAnswer | undefined;
    blocker: ChatPaneSendBlocker | null;
    messages: readonly ChatMessage[];
    answeredQuestionId: string | null;
  },
  _options = {},
): { deliver: DeliverTypedAnswer; questionId: string } | null {
  const typedAnswer = composer.folders?.length ? null : findTypedAnswerTarget({
    deliver,
    blocker,
    attachmentCount: composer.attachments.length,
    messages,
  });
  return typedAnswer !== null && typedAnswer.questionId !== answeredQuestionId ? typedAnswer : null;
}

/** Where a flushed queue can steer: only a live-delivery queue without folder context has a target. */
function queuedMidRunTarget(
  { liveDelivery, queuedInputs, deliver, blocker, messages }: {
    liveDelivery: boolean;
    queuedInputs: readonly QueuedChatInput[];
    deliver: DeliverMidRunMessage | undefined;
    blocker: ChatPaneSendBlocker | null;
    messages: readonly ChatMessage[];
  },
  _options = {},
): { deliver: DeliverMidRunMessage; runId: string } | null {
  return liveDelivery && !queuedInputs.some(input => input.folders?.length) ? findMidRunTarget({
    deliver,
    blocker, messages,
  }) : null;
}
