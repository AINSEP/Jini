import { useCallback, useEffect, useRef } from 'react';
import type { ChatMessage } from '@jini-ai/chat';
import { joinMessageOrigins, type ChatMessageOrigin } from '../../../../core/message-origin.js';
import type { UseComposerResult } from '../../../hooks/useComposer.js';
import type { UseConversationResult } from '../../../hooks/useConversation.js';
import { findAwaitedTypedAnswerId, isChatPaneQueueableBlocker, type ChatPaneSendBlocker } from '../rules.js';
import type { DeliverMidRunMessage, DeliverTypedAnswer } from '../types.js';
import { createChatLocalId } from './chat-pane-local-id.js';
import { beginQueueSend } from './queue-memory.js';
import { hydratedQueueScope, removeStoredQueueIds, savedQueueId } from './queue-storage.js';
import type { PanePrompt } from './chat-pane-prompt.hooks.js';
import type { PaneEnvironment, QueuedChatInput } from './chat-pane-state.hooks.js';
import { findMidRunTarget, type PaneTurns } from './chat-pane-turns.hooks.js';
import type { UseChatPaneOptions, UseChatPaneResult } from './useChatPane.hooks.js';

type PaneActions = Pick<UseChatPaneResult, 'send' | 'retrySend' | 'sendAsNewMessage' | 'interruptSend' | 'cancelQueued' | 'cancelQueuedMessage' | 'reset' | 'retryTurn' | 'continueQueue'>;

export function usePaneActions({ environment, prompt, turns }: {
  environment: PaneEnvironment; prompt: PanePrompt; turns: PaneTurns;
}, _optional = {}): PaneActions {
  const { queueActions, sendGuardedPrompt, discardQueuedUploads } = prompt;
  const { answerWaitingQuestion, sendOrdinaryTurn, sendIntoRunningTurn, sendTextTurn } = turns;
  const send = usePaneSend({ ...environment, queueActions, answerWaitingQuestion, sendOrdinaryTurn });
  const { retrySend, sendAsNewMessage, interruptSend } = useRetryAndNewMessage({ ...environment, send, queueActions, sendGuardedPrompt, sendOrdinaryTurn, sendTextTurn });
  const cancelQueued = useCancelQueued({ ...environment, queueActions, discardQueuedUploads });
  const cancelQueuedMessage = queueActions.remove;
  const recovery = useQueuedFlushEffect({ ...environment, cancelQueued, queueActions, sendGuardedPrompt, sendIntoRunningTurn });
  const reset = usePaneReset({ ...environment, queueActions });
  return { send, retrySend, sendAsNewMessage, interruptSend, cancelQueued, cancelQueuedMessage, reset, ...recovery };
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
    const provenance = composer.readDraftProvenance?.();
    // Until upload completes, an empty attachment list is not evidence of a text-only answer.
    if (uploadingWhileStreaming) {
      await sendOrdinaryTurn(prompt, { origin, provenance });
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
      await answerWaitingQuestion({ ...typedAnswer, text: prompt, origin, provenance });
      return;
    }
    await sendOrdinaryTurn(prompt, { origin, provenance });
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

function useRetryAndNewMessage({ state, controllers, composerState, send, queueActions, sendGuardedPrompt, sendOrdinaryTurn, sendTextTurn }: PaneEnvironment
  & Pick<PanePrompt, 'queueActions' | 'sendGuardedPrompt'> & Pick<PaneTurns, 'sendOrdinaryTurn' | 'sendTextTurn'> & Pick<UseChatPaneResult, 'send'>, _optional = {}): Pick<UseChatPaneResult, 'retrySend' | 'sendAsNewMessage' | 'interruptSend'> {
  const { composer } = controllers;
  const { latestComposerRef, sendBlocker } = composerState;
  const { refusedSendRef, startingPromptRef, deliveringTypedAnswerRef, submittedComposerRef, setTypedAnswerNotice, guard } = state;
  const retrySend = useCallback(async () => {
    if (queueActions.isBatchPaused()) return;
    const refused = refusedSendRef.current;
    if (refused === null || latestComposerRef.current.draft === refused.draft) {
      await send();
      return;
    }
    if (queueActions.isReserved() || sendBlocker !== null || startingPromptRef.current) return;
    const origin = joinMessageOrigins({ origins: [refused.origin,
      ...(latestComposerRef.current.draft ? [readComposerOrigin({ composer: latestComposerRef.current.composer })] : [])] });
    await sendGuardedPrompt({ redaction: refused.redaction, origin, provenance: refused.provenance, attachments: refused.attachments, composerDraft: refused.draft, folders: refused.folders });
  }, [send, sendBlocker, sendGuardedPrompt, queueActions]);

  const sendAsNewMessage = useCallback(async (text?: string) => {
    if (text !== undefined) {
      if (queueActions.isReserved()) throw new Error('A queued message action is pending. Retry when it settles.');
      await sendTextTurn(text);
      return;
    }
    const prompt = composer.draft.trim();
    if (queueActions.isReserved() || !prompt || composerDeliveryBlocked({ delivering: deliveringTypedAnswerRef.current, starting: startingPromptRef.current, composer, submitted: submittedComposerRef.current })) return;
    setTypedAnswerNotice(null);
    guard.clearNotice();
    await sendOrdinaryTurn(prompt, { origin: readComposerOrigin({ composer }), provenance: composer.readDraftProvenance?.() });
  }, [composer, guard.clearNotice, sendOrdinaryTurn, sendTextTurn, queueActions]);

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
  & Pick<PanePrompt, 'queueActions' | 'sendGuardedPrompt'> & Pick<PaneTurns, 'sendIntoRunningTurn'> & Pick<UseChatPaneResult, 'cancelQueued'>, _optional = {}) {
  const { queuedTurn, automaticInputs: queuedInputs } = queue;
  const { queuedForLiveDeliveryRef, queuedConversationIdRef, startingPromptRef, activeUploadCount, attachmentError } = state;
  const { conversation } = controllers;
  const { sendBlocker } = composerState;
  const last = conversation.messages.findLast(message => message.role === 'assistant' && message.runStatus);
  const interrupted = interruptedReply(last);
  const held = interrupted && !releasedByStop(last, queue.queuedInputs);
  // Upload-waiting sends can steer once the image arrives. Other queued turns wait for a fully
  // clear blocker. The click and the completion effect share the same synchronous reservation, taken
  // before awaiting so re-renders cannot send it twice. Only the completion effect may steer, and
  // neither path can take a restored message.
  const drain = (target: ReturnType<typeof queuedMidRunTarget>, recovery = false) => {
    if (options.disabled || queuedTurn === null || startingPromptRef.current || queuedConversationIdRef.current !== options.conversationId) return;
    const release = queueActions.beginFlush({ recover: recovery, ids: new Set(queuedInputs.map(input => input.id)) });
    if (release === null) return;
    queuedForLiveDeliveryRef.current = false;
    const settled = dispatchQueuedBatch({
      options, state, target, turn: queuedTurn, inputs: queuedInputs, sendGuardedPrompt, sendIntoRunningTurn,
      continueAfterAssistantId: recovery && interrupted ? last.id : undefined,
      restoreToDraft: canRestoreQueuedDraft({ recovery, hasStorage: Boolean(options.queueStorage), inputs: queuedInputs }),
    });
    // Both an automatic refusal and a refused Continue leave the batch held.
    void settled.then(() => release(), (error: unknown) => release({ error, pause: true }));
  };
  const blocked = uploadsBlockFlush({ activeUploadCount, attachmentError });
  useEffect(() => {
    if (state.queuedStorageRef.current !== options.queueStorage) {
      cancelQueued();
      state.queuedStorageRef.current = options.queueStorage;
      state.typedAnswerGenerationRef.current += 1;
      return;
    }
    if (queuedConversationIdRef.current !== options.conversationId && queue.queuedInputs.length) {
      // The conversation changed while this prompt waited behind a streaming run — sending it now
      // would post it into a conversation the user never saw it queued against. Drop it instead
      // (same as `cancelQueued`) rather than misrouting it. A stored queue keeps its saved copy,
      // and an unstored one was parked in the queue memory before this ran.
      cancelQueued();
      return;
    }
    if (queuedTurn === null) {
      queuedForLiveDeliveryRef.current = false;
      return;
    }
    if (blocked || held) return;
    const target = queuedMidRunTarget({
      liveDelivery: queuedForLiveDeliveryRef.current,
      queuedInputs,
      deliver: options.deliverMidRunMessage,
      blocker: sendBlocker,
      messages: conversation.messages,
    });
    // The conversation copies run events onto its messages one effect after streaming stops, so a
    // consumed receipt can still be missing from the transcript when the send blocker clears. A
    // live-accepted copy therefore waits until the run's own message reaches a terminal status, and
    // so does plain text, or a failed turn can look successful.
    if (target === null && waitingForOutcome(last, sendBlocker)) return;
    drain(target);
  });
  return useLatestQueueRecovery({
    conversationId: options.conversationId,
    queueStorage: options.queueStorage,
    actions: queueRecoveryActions({ options, blocked, sendBlocker, queueActions, queuedTurn, last, drain, conversation, state }),
  });
}

type QueueRecovery = Pick<UseChatPaneResult, 'continueQueue' | 'retryTurn'>;

// A Continue or Retry button may be clicked after a later render than the one that offered it. Run
// what the newest render offers, so nothing it captured (rows, reply, blockers) is stale, and only
// while the conversation and storage owner are still the ones it was offered for.
function useLatestQueueRecovery({ actions, conversationId, queueStorage }: {
  actions: QueueRecovery;
  conversationId: UseChatPaneOptions['conversationId'];
  queueStorage: UseChatPaneOptions['queueStorage'];
}): QueueRecovery {
  const latest = useRef({ actions, conversationId, queueStorage });
  latest.current = { actions, conversationId, queueStorage };
  const offered = (name: keyof QueueRecovery) => () => {
    const now = latest.current;
    if (now.conversationId === conversationId && now.queueStorage === queueStorage) now.actions[name]?.();
  };
  return {
    ...(actions.continueQueue ? { continueQueue: offered('continueQueue') } : {}),
    ...(actions.retryTurn ? { retryTurn: offered('retryTurn') } : {}),
  };
}

function canRestoreQueuedDraft({ recovery, hasStorage, inputs }: {
  recovery: boolean; hasStorage: boolean; inputs: readonly QueuedChatInput[];
}): boolean {
  return !recovery && !hasStorage && !inputs.some(input => input.preserveComposer);
}

function interruptedReply(message: ChatMessage | undefined): message is ChatMessage {
  return message?.runStatus === 'failed' || message?.runStatus === 'canceled';
}

// A message submitted after the host asked to stop this reply was not waiting on its outcome. One
// older row holds the whole queue, so nothing overtakes it.
function releasedByStop(reply: ChatMessage, inputs: readonly QueuedChatInput[]) {
  return reply.runStatus === 'canceled' && inputs.every(input => input.afterStopOf === reply.id);
}

function queueRecoveryActions({ options, blocked, sendBlocker, queueActions, queuedTurn, last, drain, conversation, state }:
  Pick<PaneEnvironment, 'options' | 'state'> & Pick<PanePrompt, 'queueActions'> & {
    blocked: boolean;
    sendBlocker: ChatPaneSendBlocker | null;
    queuedTurn: PaneEnvironment['queue']['queuedTurn'];
    last: ChatMessage | undefined;
    drain: (target: null, recovery: true) => void;
    conversation: UseConversationResult;
  }) {
  if (options.disabled || blocked || sendBlocker !== null || queueActions.isReserved()) return {};
  const interrupted = interruptedReply(last);
  return {
    ...(queuedTurn && (interrupted || queueActions.error) ? { continueQueue: () => drain(null, true) } : {}),
    ...(interrupted ? retryAction({ conversation, queueActions, id: last.id, state }) : {}),
  };
}

function dispatchQueuedBatch({ options, state, target, turn, inputs, sendGuardedPrompt, sendIntoRunningTurn,
  continueAfterAssistantId, restoreToDraft }: Pick<PaneEnvironment, 'options' | 'state'>
  & Pick<PanePrompt, 'sendGuardedPrompt'> & Pick<PaneTurns, 'sendIntoRunningTurn'> & {
    target: ReturnType<typeof queuedMidRunTarget>;
    turn: NonNullable<PaneEnvironment['queue']['queuedTurn']>;
    inputs: QueuedChatInput[];
    continueAfterAssistantId: string | undefined;
    restoreToDraft: boolean;
  }) {
  const ids = new Set(inputs.map(input => input.id));
  const attachments = inputs.flatMap(input => input.attachments);
  const removeFromPane = () => {
    if (state.queuedConversationIdRef.current === options.conversationId && state.queuedStorageRef.current === options.queueStorage) {
      state.setQueuedInputs(current => current.filter(input => !ids.has(input.id)));
    }
  };
  const saved = hydratedQueueScope(state, options);
  const settle = beginQueueSend({ memory: options.queueMemory, conversationId: options.conversationId, ids });
  const retireFromStorage = () => {
    settle({ accepted: true });
    if (saved) removeStoredQueueIds(saved.storage, saved.id, new Set(inputs.map(savedQueueId)));
  };
  const sent = target !== null
    ? sendIntoRunningTurn({ ...target, turn, inputs, attachments, retireFromStorage,
      ...(restoreToDraft ? { restoreToDraft: removeFromPane } : {}) })
    : sendGuardedPrompt({ redaction: turn, inputs, attachments, preserveComposer: inputs.every(input => input.preserveComposer),
      ...(continueAfterAssistantId === undefined ? {} : { continueAfterAssistantId }),
      ...(restoreToDraft ? { onTransportRefused: removeFromPane } : {}),
      onTransportAccepted: () => { retireFromStorage(); removeFromPane(); },
    });
  return sent.finally(() => settle({ accepted: false }));
}

function waitingForOutcome(last: ChatMessage | undefined, blocker: ChatPaneSendBlocker | null) {
  return blocker !== null || last?.runStatus === 'running' || last?.runStatus === 'queued';
}

// Retry replaces the transcript tail. Never offer it on an older failure with newer replies.
function retryAction({ conversation, queueActions, id, state }: {
  conversation: UseConversationResult; queueActions: PanePrompt['queueActions']; id: string; state: PaneEnvironment['state'];
}) {
  const { messages } = conversation;
  if (messages.at(-1)?.id !== id || messages.at(-2)?.role !== 'user') return {};
  return { retryTurn: () => {
    if (state.startingPromptRef.current || state.deliveringTypedAnswerRef.current) return;
    const release = queueActions.beginFlush({ recover: true });
    if (!release) return;
    // Pending live input belongs to the interrupted run. A retry runs that turn on its own.
    state.queuedForLiveDeliveryRef.current = false;
    void conversation.retry(id).then(() => release(), (error: unknown) => release({ error }));
  } };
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
  return liveDelivery && !queuedInputs.some(input => input.preserveComposer || input.folders?.length) ? findMidRunTarget({
    deliver,
    blocker, messages,
  }) : null;
}
