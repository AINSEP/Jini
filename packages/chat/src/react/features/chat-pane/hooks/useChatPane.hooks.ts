import { useEffect, useRef } from 'react';
import type { ObservedChatPane } from '@jini-ai/core/contracts/site/chat-core';
import { useChatObserver } from '../../../hooks/context.js';
import type { ErrorReporter } from '@jini-ai/core/errors/reporter';
import type { SurfaceEmission } from '@jini-ai/core';
import type { ChatAttachment, ChatMessage, ChatTransport } from '@jini-ai/chat';
import type { AcceptedChatInput } from '../../../../core/accepted-input.js';
import type { ComposerHistoryStoragePort } from '../../../../core/composer-history.js';
import type { UserTextRedactionOptions } from '../../../../core/user-text-redaction.js';
import type { UseComposerResult } from '../../../hooks/useComposer.js';
import { useConversation, type UseConversationOptions, type UseConversationResult } from '../../../hooks/useConversation.js';
import type { ChatPaneReadiness } from '../readiness.js';
import type { ChatPaneSendBlocker } from '../rules.js';
import type {
  ChatPaneActivity, ChatPaneAgent, ChatPaneAttachmentUploadOptions, ChatPaneAgentSelection,
  ChatPaneRunContext, ChatPaneWorkingDirectoryAccess, DeliverMidRunMessage, DeliverTypedAnswer, TypedAnswerNotice,
} from '../types.js';
import { queuedActionsDisabled, usePaneActions } from './chat-pane-actions.hooks.js';
import { usePanePrompt } from './chat-pane-prompt.hooks.js';
import { useHostConversation, usePaneComposerState, usePaneControllers, usePaneQueue, usePaneState } from './chat-pane-state.hooks.js';
import { useQueueStorageOwner } from './queue-storage.js';
import { usePaneTurns } from './chat-pane-turns.hooks.js';
import type { UseChatPaneWorkingDirectoryResult } from './useChatPaneWorkingDirectory.hooks.js';
import { useQueuePersistence } from './useQueuePersistence.hooks.js';
import { useParkQueueOnLeave, useQueueMemoryOwner, useTakeParkedQueue } from './useQueueMemory.hooks.js';
import type { useQueuedMessages } from './useQueuedMessages.hooks.js';

export interface UseChatPaneOptions extends UserTextRedactionOptions, Pick<UseConversationOptions, 'report' | 'resolveRetryContext'> {
  readonly reporter?: Pick<ErrorReporter, "record"> | undefined;
  /** Prevents dispatching recovery actions while the pane is disabled. */
  disabled?: boolean;
  useQueuedMessagesHook?: typeof useQueuedMessages;
  transport: ChatTransport;
  agents: readonly ChatPaneAgent[];
  /** `agents` is still filling in: a selected agent that has not arrived yet is kept, not replaced. */
  agentsLoading?: boolean;
  initialMessages?: ChatMessage[];
  /** Hydrate an initially unkeyed pane when the host reopens its remembered chat. */
  hydrateInitialMessages?: boolean;
  openingDraft?: import('../../../hooks/opening-composer-draft.js').OpeningComposerDraft;
  conversationLoading?: boolean;
  refreshSignal?: import('../../../hooks/useConversation.js').UseConversationOptions['refreshSignal'];
  conversationId?: string | null;
  initialSelection?: ChatPaneAgentSelection;
  selection?: ChatPaneAgentSelection;
  onSelectionChange?: (selection: ChatPaneAgentSelection) => void;
  runContext?: ChatPaneRunContext;
  initialDraft?: string;
  draftStorage?: import('../../../hooks/composer-draft-storage.js').TrustedComposerDraftStorage;
  composerHistoryScope?: string;
  composerHistoryStorage?: ComposerHistoryStoragePort;
  /** Omit for a memory-only queue. Restored messages always require an explicit send. */
  queueStorage?: import('./queue-storage.js').ChatQueueStoragePort;
  /** See `ChatPaneProps.queueMemory`. */
  queueMemory?: import('./queue-memory.js').ChatQueueMemory | undefined;
  /** Recall retention; defaults to 100. */
  composerHistoryCap?: number;
  /** Forwarded verbatim to `useComposer`; see `validateAttachments` there for the contract. */
  validateAttachments?: (attachments: readonly ChatAttachment[]) => Promise<readonly ChatAttachment[]>;
  uploadAttachments?: (
    files: File[],
    options?: ChatPaneAttachmentUploadOptions,
  ) => Promise<ChatAttachment[]>;
  onActivityChange?: (activity: ChatPaneActivity) => void;
  onReadinessChange?: (readiness: ChatPaneReadiness) => void;
  onMessagesChange?: (messages: ChatMessage[]) => void;
  subscribeToSurfaces?: (listener: (emission: SurfaceEmission) => void) => () => void;
  workingDirectory?: string | null;
  initialWorkingDirectory?: string | null;
  onChangeWorkingDirectory?: (workingDirectory: string | null) => void;
  workingDirectoryAccess?: ChatPaneWorkingDirectoryAccess;
  /**
   * Whether a configured BYOK/API turn should bypass the CLI-selection blocker below — the
   * caller's resolved {@link isChatPaneApiModeConfigured}. Omitted (or `false`) keeps today's
   * behavior: no selected agent always blocks sending.
   */
  apiModeConfigured?: boolean;
  /** See `ChatPaneProps.deliverTypedAnswer`. Omitted keeps today's queue-while-streaming behavior. */
  deliverTypedAnswer?: DeliverTypedAnswer;
  /** See `ChatPaneProps.deliverMidRunMessage`. Omitted keeps today's queue-while-streaming behavior. */
  deliverMidRunMessage?: DeliverMidRunMessage;
}

export interface UseChatPaneResult extends UseChatPaneWorkingDirectoryResult {
  /** Show a localized non-secret notice when a paste was removed. Cleared by the next send or {@link dismissSecretRedacted}. */
  secretRedacted: boolean;
  /** Hides the redaction notice. */
  dismissSecretRedacted: () => void;
  conversation: UseConversationResult;
  composer: UseComposerResult;
  selection: ChatPaneAgentSelection;
  selectedAgent: ChatPaneAgent | undefined;
  /**
   * The runtime inventory this pane is choosing from.
   *
   * Exposed so a caller can tell whether a selection *would* be honored before making it.
   * {@link setSelection} normalizes an unknown or unavailable agent to the first available one —
   * right for a picker, which must not break when a runtime disappears, and wrong for a
   * programmatic caller, which would otherwise be told its choice succeeded while a different
   * runtime was selected.
   */
  agents: readonly ChatPaneAgent[];
  activity: ChatPaneActivity;
  readiness: ChatPaneReadiness;
  canSend: boolean;
  /**
   * Why a send would be refused, or `null` when the pane is ready. `canSend` additionally requires
   * a submittable composer; a caller supplying its own prompt should gate on this instead.
   */
  sendBlocker: ChatPaneSendBlocker | null;
  isUploadingAttachments: boolean;
  attachmentError: Error | null;
  setSelection: (selection: ChatPaneAgentSelection) => void;
  addAttachments: (files: File[]) => Promise<void>;
  send: () => Promise<void>;
  /**
   * Sends `prompt` through the same guarded path as the composer's `send()` — same blocker checks,
   * staged attachments, composer reset, attachment-batch rotation, and `onActivityChange('queued')`.
   * Exists so non-composer callers (agent control) cannot drift into a weaker send.
   *
   * @throws If {@link UseChatPaneResult.sendBlocker} is non-null, or `prompt` is blank. `send()`
   * pre-checks and never triggers this; agent-driven callers get a describable refusal instead of a
   * silent no-op.
   */
  sendPrompt: (prompt: string) => Promise<void>;
  /**
   * Sends the newest refused composer send again (see `conversation.sendError`). When that text is
   * back in the composer it goes out from there like {@link send}; when something new was typed
   * since, the refused text goes out on its own and the composer keeps the new typing.
   */
  retrySend: () => Promise<void>;
  /** Retry the latest interrupted reply or send the waiting batch as a new turn. */
  retryTurn?: () => void;
  continueQueue?: () => void;
  /**
   * The prompt waiting for the in-flight run to finish, or `null` when nothing is queued. Exposed
   * so the pane can SHOW it — a queued turn that is invisible is indistinguishable from one that
   * was silently swallowed.
   */
  queuedPrompt: string | null;
  /** Individual queued messages, in send order, with their own staged files. */
  queuedMessages: readonly (AcceptedChatInput & { restored?: boolean; needsReattach?: string[] })[];
  /** Stops the current reply, then sends only this unsent local input. */
  sendQueuedMessageNow: (input: { id: string }, options?: {}) => Promise<void>;
  queuedMessageBusyId: string | null;
  queuedBatchPaused?: boolean;
  queuedMessageError: Error | null;
  queuedMessageActionsDisabled: boolean;
  /** Drops only the named queued message. */
  cancelQueuedMessage: (input: { id: string }, options?: {}) => void;
  /** Drops the queued prompt without ever sending it. */
  cancelQueued: () => void;
  /**
   * Delivery failure for the last typed answer, or `null`. Failures retain the draft; a definitive
   * not-pending refusal queues one ordinary message instead. Cleared by the next send and `reset()`.
   */
  typedAnswerNotice: TypedAnswerNotice | null;
  /**
   * Sends the composer draft as an ordinary next turn (queued behind a running run, as {@link send}
   * does), bypassing typed-answer routing. Pass text to send or queue it without taking the draft or files.
   * With supplied text, rejects when the message cannot be sent or queued.
   */
  sendAsNewMessage: (text?: string) => Promise<void>;
  /**
   * @deprecated Use send and let Composer apply sendDisabled to keyboard shortcuts.
   * Legacy name for the modifier-key send shortcut; uses {@link send} and keeps the run going.
   * Previously queue-then-cancel rather than cancel-then-send kept both paths on one flush so a
   * cancel that never landed could not strand the prompt. Sharing send now also preserves that
   * queue ownership, while a capable run reads the input after its current step.
   */
  interruptSend: () => void;
  reset: () => void;
}

export function useChatPane(required: UseChatPaneOptions, { useConversationHook = useConversation }: { useConversationHook?: typeof useConversation } = {}): UseChatPaneResult {
  const queueStorage = useQueueStorageOwner(required.queueStorage);
  const queueMemory = useQueueMemoryOwner({ queueMemory: required.queueMemory, queueStorage });
  const options = { ...(queueStorage ? { ...required, queueStorage } : required), queueMemory };
  const state = usePaneState(options);
  const observer = useChatObserver();
  const live = useRef<ObservedChatPane | null>(null);
  const pane = useRef<ObservedChatPane>({
    conversationId: () => live.current?.conversationId() ?? null,
    sendPrompt: text => live.current!.sendPrompt(text),
  }).current;
  const controllers = usePaneControllers({ options, guard: state.guard, activeUploadCount: state.activeUploadCount, attachmentBatchIdRef: state.attachmentBatchIdRef, useConversationHook, pane });
  useParkQueueOnLeave({ options, state });
  const queue = usePaneQueue({ options, state, controllers });
  const composerState = usePaneComposerState({ options, state, controllers });
  const environment = { options, state, controllers, queue, composerState };
  const prompt = usePanePrompt(environment);
  const turns = usePaneTurns({ environment, prompt });
  const actions = usePaneActions({ environment, prompt, turns });
  useQueuePersistence(environment);
  useTakeParkedQueue(environment);
  const hostConversation = useHostConversation({ conversation: controllers.conversation, stopRequestedReplyRef: state.stopRequestedReplyRef });
  const { guard, activeUploadCount, attachmentError, typedAnswerNotice } = state;
  const { conversation, composer, selection, selectedAgent, readiness, workingDirectoryState } = controllers;
  const { activity, queuedInputs } = queue;
  const { setSelection, canSend, sendBlocker } = composerState;
  const { queueActions, sendPrompt, addAttachments } = prompt;
  const visibleQueue = queuedInputs.filter(input => !queueActions.pendingBatchIds?.has(input.id));
  useEffect(() => { live.current = { conversationId: () => conversation.conversationId, sendPrompt }; });
  useEffect(() => observer?.mount(pane), [observer, pane]);

  return {
    secretRedacted: guard.secretRedacted,
    dismissSecretRedacted: guard.clearNotice,
    conversation: hostConversation, composer, selection, selectedAgent, agents: options.agents, activity, readiness,
    canSend: canSend && !queueActions.isReserved(),
    sendBlocker,
    isUploadingAttachments: activeUploadCount > 0,
    attachmentError,
    ...workingDirectoryState,
    setSelection,
    addAttachments,
    ...actions,
    sendPrompt,
    queuedPrompt: visibleQueue.map(input => input.text).join('\n\n') || null,
    // The transcript already shows live-accepted inputs. Their fallback copies cannot be canceled locally.
    queuedMessages: visibleQueue.filter(input => input.liveMessageId === undefined),
    sendQueuedMessageNow: queueActions.sendNow,
    queuedMessageBusyId: queueActions.busyId,
    queuedBatchPaused: queueActions.isBatchPaused(),
    queuedMessageError: queueActions.error,
    queuedMessageActionsDisabled: options.disabled === true || queuedActionsDisabled({ sendBlocker, activeUploadCount, attachmentError, queueActions }),
    typedAnswerNotice,
  };
}
