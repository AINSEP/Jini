import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react';
import type { ChatInputProvenance, ChatMessageOrigin } from '../../../../core/message-origin.js';
import type { ChatAttachment, ChatMessage } from '@jini-ai/chat';
import { acceptedInputEvent, projectAcceptedInputEvents, type AcceptedChatInput } from '../../../../core/accepted-input.js';
import type { UserTextRedaction } from '../../../../core/user-text-redaction.js';
import { readCachedAttachmentBatchId } from '../../../hooks/composer-draft-cache.js';
import { useComposer, type UseComposerResult } from '../../../hooks/useComposer.js';
import type { UseConversationOptions, UseConversationResult } from '../../../hooks/useConversation.js';
import { useUserTextGuard } from '../../../hooks/useUserTextGuard.js';
import { definedProps } from '../../../util/defined-props.js';
import { resolveChatPaneReadiness, type ChatPaneReadiness } from '../readiness.js';
import { paneSelectionFor, pickedSelection, requestedModelFor } from '../requested-selection.js';
import { appendQueuedTurn, findChatPaneSendBlocker, type ChatPaneSendability, type ChatPaneSendBlocker } from '../rules.js';
import type { ChatPaneActivity, ChatPaneAgent, ChatPaneAgentSelection, ChatPaneAttachmentUploadOptions, TypedAnswerNotice } from '../types.js';
import { createChatLocalId } from './chat-pane-local-id.js';
import type { UseChatPaneOptions } from './useChatPane.hooks.js';
import { useChatPaneWorkingDirectory, type UseChatPaneWorkingDirectoryResult } from './useChatPaneWorkingDirectory.hooks.js';

type Setter<T> = Dispatch<SetStateAction<T>>;
interface RefusedSend {
  redaction: UserTextRedaction;
  draft: string;
  origin: ChatMessageOrigin;
  provenance?: ChatInputProvenance | undefined;
  attachments: ChatAttachment[];
  folders: string[];
}

/** Staged files belong to one queued message, including a message without any files. */
export type QueuedChatInput = AcceptedChatInput & { attachments: ChatAttachment[]; liveMessageId?: string; restored?: boolean; needsReattach?: string[]; storedId?: string;
  /** The reply the host had asked to stop when this was submitted. Never stored: a reloaded row stays held. */
  afterStopOf?: string; preserveComposer?: boolean };

type QueueOwner = Awaited<ChatPaneAttachmentUploadOptions['queueOwner']>;
interface ActiveUpload {
  readonly names: string[];
  assignOwner(owner: QueueOwner): void;
}

export interface PaneState {
  guard: ReturnType<typeof useUserTextGuard>;
  activeUploadCount: number;
  setActiveUploadCount: Setter<number>;
  attachmentError: Error | null;
  setAttachmentError: Setter<Error | null>;
  storedQueuedInputs: QueuedChatInput[];
  setQueuedInputs: Setter<QueuedChatInput[]>;
  queuedUploadOwnersRef: RefObject<Map<AbortController, string>>;
  queuedForLiveDeliveryRef: RefObject<boolean>;
  stopRequestedReplyRef: RefObject<string | null>;
  submittedComposerRef: RefObject<UseComposerResult | null>;
  startingPromptRef: RefObject<boolean>;
  refusedSendRef: RefObject<RefusedSend | null>;
  typedAnswerNotice: TypedAnswerNotice | null;
  setTypedAnswerNotice: Setter<TypedAnswerNotice | null>;
  deliveringTypedAnswerRef: RefObject<boolean>;
  answeredQuestionIdRef: RefObject<string | null>;
  typedAnswerGenerationRef: RefObject<number>;
  typedAnswerConversationRef: RefObject<string | null | undefined>;
  queuedConversationIdRef: RefObject<string | null | undefined>;
  queuedStorageRef: RefObject<UseChatPaneOptions['queueStorage']>;
  hydratedQueueRef: RefObject<{ id: string; storage: NonNullable<UseChatPaneOptions['queueStorage']> } | undefined>;
  mountedRef: RefObject<boolean>;
  attachmentGenerationRef: RefObject<number>;
  attachmentBatchIdRef: RefObject<string>;
  batchConversationIdRef: RefObject<string | null | undefined>;
  activeUploadsRef: RefObject<Map<AbortController, ActiveUpload>>;
}

export interface PaneControllers {
  requestedSelection: ChatPaneAgentSelection;
  selection: ChatPaneAgentSelection;
  selectedAgent: ChatPaneAgent | undefined;
  readiness: ChatPaneReadiness;
  setInternalSelection: Setter<ChatPaneAgentSelection>;
  conversation: UseConversationResult;
  composer: UseComposerResult;
  workingDirectoryState: UseChatPaneWorkingDirectoryResult;
}

export interface PaneQueue {
  activity: ChatPaneActivity;
  queuedInputs: QueuedChatInput[];
  automaticInputs: QueuedChatInput[];
  queuedTurn: UserTextRedaction | null;
}

export interface PaneComposerState {
  setSelection: (next: ChatPaneAgentSelection) => void;
  sendBlocker: ChatPaneSendBlocker | null;
  canSend: boolean;
  latestComposerRef: RefObject<{ composer: UseComposerResult; draft: string; folders: string[]; attachments: ChatAttachment[] }>;
}

export interface PaneEnvironment {
  options: UseChatPaneOptions;
  state: PaneState;
  controllers: PaneControllers;
  queue: PaneQueue;
  composerState: PaneComposerState;
}

export function usePaneState(options: UseChatPaneOptions, _optional = {}): PaneState {
  const guard = useUserTextGuard(options);
  const [activeUploadCount, setActiveUploadCount] = useState(0);
  const [attachmentError, setAttachmentError] = useState<Error | null>(null);
  // MOVE: Keep the signal with each sanitized input; re-redaction cannot detect the original paste.
  const [storedQueuedInputs, setQueuedInputs] = useState<QueuedChatInput[]>([]);
  // MOVE: Uploads belong to the input that submitted them, even if a later message is queued first.
  const queuedUploadOwnersRef = useRef(new Map<AbortController, string>());
  // A send held for uploads or a human card resumes live; a refused delivery waits for run end.
  const queuedForLiveDeliveryRef = useRef(false);
  const stopRequestedReplyRef = useRef<string | null>(null);
  const submittedComposerRef = useRef<UseComposerResult | null>(null);
  const startingPromptRef = useRef(false);
  const refusedSendRef = useRef<RefusedSend | null>(null);
  const [typedAnswerNotice, setTypedAnswerNotice] = useState<TypedAnswerNotice | null>(null);
  // Shared delivery lock: a second Enter cannot submit the same answer or screenshot twice.
  const deliveringTypedAnswerRef = useRef(false);
  // MOVE: A delivered or definitively closed question cannot consume the next draft before tool_result arrives.
  const answeredQuestionIdRef = useRef<string | null>(null);
  // Bumped by `reset()` and a conversation switch; a delivery that settles under a different value
  // belongs to a composer that no longer exists and must neither clear the draft nor set a notice.
  const typedAnswerGenerationRef = useRef(0);
  const typedAnswerConversationRef = useRef(options.conversationId);
  // The conversation `queuedPrompt` was queued against. Compared with `options.conversationId` at
  // flush time so a prompt queued behind a streaming run in one conversation can never be posted
  // into a different one the caller switched to before that run finished.
  const queuedConversationIdRef = useRef<string | null | undefined>(undefined);
  const queuedStorageRef = useRef(options.queueStorage);
  const hydratedQueueRef = useRef<PaneState['hydratedQueueRef']['current']>(undefined);
  const mountedRef = useRef(true);
  const attachmentGenerationRef = useRef(0);
  // Every attachment staged for one turn must share one upload batch (the daemon refuses a turn
  // spanning two). So a mount that will restore cached attachments starts in THEIR batch rather
  // than a new one; see `readCachedAttachmentBatchId`.
  const [initialAttachmentBatchId] = useState(
    () => options.openingDraft?.batchId ?? readCachedAttachmentBatchId({ conversationId: options.conversationId ?? options.openingDraft?.storageId }) ?? createChatLocalId({}),
  );
  const attachmentBatchIdRef = useRef(initialAttachmentBatchId);
  const batchConversationIdRef = useRef(options.conversationId);
  const activeUploadsRef = useRef(new Map<AbortController, ActiveUpload>());
  return {
    guard, activeUploadCount, setActiveUploadCount, attachmentError, setAttachmentError,
    storedQueuedInputs, setQueuedInputs, queuedUploadOwnersRef, queuedForLiveDeliveryRef, stopRequestedReplyRef,
    submittedComposerRef, startingPromptRef, refusedSendRef, typedAnswerNotice, setTypedAnswerNotice,
    deliveringTypedAnswerRef, answeredQuestionIdRef, typedAnswerGenerationRef, typedAnswerConversationRef,
    queuedConversationIdRef, queuedStorageRef, hydratedQueueRef, mountedRef, attachmentGenerationRef, attachmentBatchIdRef, batchConversationIdRef, activeUploadsRef,
  };
}

/** The mark a submission carries into the queue; take it before the first await. */
export function stopMark(
  { stopRequestedReplyRef }: Pick<PaneState, 'stopRequestedReplyRef'>, _optional = {},
): Pick<QueuedChatInput, 'afterStopOf'> {
  const replyId = stopRequestedReplyRef.current;
  return replyId === null ? {} : { afterStopOf: replyId };
}

/**
 * The conversation the host sees. Its awaitable Stop leaves the reply streaming until the server
 * confirms, so a message can still queue behind it: note which reply was asked to stop. The pane's
 * own "Send now" keeps the unwrapped call.
 */
export function useHostConversation(
  { conversation, stopRequestedReplyRef }: { conversation: UseConversationResult } & Pick<PaneState, 'stopRequestedReplyRef'>,
  _optional = {},
): UseConversationResult {
  const latestRef = useRef(conversation);
  latestRef.current = conversation;
  const cancelAndWait = useCallback(() => {
    const reply = latestRef.current.messages.findLast(message => message.role === 'assistant' && message.runStatus);
    if (reply?.runStatus === 'running' || reply?.runStatus === 'queued') stopRequestedReplyRef.current = reply.id;
    return latestRef.current.cancelAndWait();
  }, []);
  return useMemo(() => ({ ...conversation, cancelAndWait }), [conversation, cancelAndWait]);
}

export function usePaneControllers({ options, guard, activeUploadCount, attachmentBatchIdRef, useConversationHook, pane }: {
  pane: NonNullable<UseConversationOptions['pane']>;
  options: UseChatPaneOptions;
  guard: PaneState['guard'];
  activeUploadCount: number;
  attachmentBatchIdRef: PaneState['attachmentBatchIdRef'];
  useConversationHook: (options: UseConversationOptions) => UseConversationResult;
}, _optional = {}): PaneControllers {
  // A lazy initializer: the initial selection is read once, like every other `useState` seed here.
  const [internalSelection, setInternalSelection] = useState<ChatPaneAgentSelection>(() => options.initialSelection ?? { agentId: '' });
  const workingDirectoryState = useChatPaneWorkingDirectory(definedProps({ source: {
    workingDirectory: options.workingDirectory,
    initialWorkingDirectory: options.initialWorkingDirectory,
    onChangeWorkingDirectory: options.onChangeWorkingDirectory,
    workingDirectoryAccess: options.workingDirectoryAccess,
  } }));
  const { requestedSelection, selection, selectedAgent, readiness } = usePaneSelection({ options, internalSelection });
  const conversation = useConversationHook({ ...paneConversationOptions({ options, guard, selection, readiness }), pane });
  useEffect(() => options.subscribeToSurfaces?.(emission => {
    // Browser-requested cards are not agent turns and cannot supply run/answer authority.
    const data = emission.channel === 'mcp-ui' ? emission.payload.resource : emission.payload;
    conversation.setMessages(messages => [...messages, {
      id: createChatLocalId({}), role: 'assistant', content: '', createdAt: Date.now(),
      events: [{ kind: 'ext', name: emission.channel, data }],
    }]);
  }), [options.subscribeToSurfaces, conversation.setMessages]);
  const composer = useComposer(definedProps({ source: {
    initialDraft: options.initialDraft,
    draftStorage: options.draftStorage,
    keepDraftOnInitialRestore: options.hydrateInitialMessages,
    openingDraft: options.openingDraft,
    openingUploadCount: options.openingDraft ? activeUploadCount : 0,
    onSavedOpeningBatch: (batchId: string | null) => { attachmentBatchIdRef.current = batchId ?? createChatLocalId({}); },
    historyMessages: conversation.messages,
    historyScope: options.composerHistoryScope,
    historyStorage: options.composerHistoryStorage,
    historyCap: options.composerHistoryCap,
    initialAgent: selection,
    conversationId: options.conversationId,
    validateAttachments: options.validateAttachments,
  } }));
  return {
    requestedSelection, selection, selectedAgent, readiness, setInternalSelection,
    conversation, composer, workingDirectoryState,
  };
}

export function usePaneQueue({ options, state, controllers }: Pick<PaneEnvironment, 'options' | 'state' | 'controllers'>, _optional = {}): PaneQueue {
  const { storedQueuedInputs, setQueuedInputs, activeUploadsRef, startingPromptRef, deliveringTypedAnswerRef,
    mountedRef, attachmentGenerationRef } = state;
  const { selectedAgent, conversation } = controllers;
  const activity: ChatPaneActivity = resolveChatPaneActivity(selectedAgent, conversation);

  const queuedInputs = useMemo(() => unconsumedQueuedInputs({ inputs: storedQueuedInputs, messages: conversation.messages }), [storedQueuedInputs, conversation.messages]);
  // Keep restored rows, and rows whose files were lost, out of both the next-turn batch and live
  // steering, even after a new run.
  const automaticInputs = useMemo(() => queuedInputs.filter(input => !input.restored && !input.needsReattach?.length), [queuedInputs]);
  const queuedTurn = useMemo(() => automaticInputs.reduce<UserTextRedaction | null>((queued, input) => appendQueuedTurn({
    queued, next: { text: input.text, secretRedacted: input.secretRedaction?.secretRedacted ?? false,
      count: input.secretRedaction?.count ?? 0 },
  }), null), [automaticInputs]);
  const releaseStateRef = useRef({ streaming: conversation.isStreaming, queued: queuedInputs.length > 0 });
  releaseStateRef.current = { streaming: conversation.isStreaming, queued: queuedInputs.length > 0 };
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onReleaseCheck = (event: Event) => {
      const { streaming, queued } = releaseStateRef.current;
      // Read mutable operation locks at dispatch time, including the gap before React renders.
      if (streaming || queued || activeUploadsRef.current.size > 0 || startingPromptRef.current || deliveringTypedAnswerRef.current) event.preventDefault();
    };
    window.addEventListener('jini:release-check', onReleaseCheck);
    return () => window.removeEventListener('jini:release-check', onReleaseCheck);
  }, []);
  // Release consumed text/files locally as well as hiding them; next-turn fallback uses this same projection.
  useEffect(() => {
    if (queuedInputs.length !== storedQueuedInputs.length) setQueuedInputs(queuedInputs);
  }, [queuedInputs, storedQueuedInputs.length]);

  useEffect(() => {
    options.onActivityChange?.(activity);
  }, [activity, options.onActivityChange]);

  useEffect(() => {
    options.onMessagesChange?.(conversation.messages);
  }, [conversation.messages, options.onMessagesChange]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      attachmentGenerationRef.current += 1;
      for (const controller of activeUploadsRef.current.keys()) controller.abort();
      activeUploadsRef.current.clear();
    };
  }, []);
  return { activity, queuedInputs, automaticInputs, queuedTurn };
}

export function usePaneComposerState({ options, state, controllers }: Pick<PaneEnvironment, 'options' | 'state' | 'controllers'>, _optional = {}): PaneComposerState {
  const { selection, selectedAgent, conversation, workingDirectoryState, composer } = controllers;
  const { activeUploadCount } = state;
  const setSelection = usePaneSelectionChange({ options, controllers });
  const sendBlocker = options.conversationLoading ? 'conversation-loading' : resolvePaneSendBlocker({
    model: selection.model,
    reasoning: selection.reasoning,
    requestedModel: requestedModelFor({ requested: controllers.requestedSelection, selection }),
    selectedAgent,
    isStreaming: conversation.isStreaming,
    activeUploadCount,
    workingDirectoryPending: workingDirectoryState.workingDirectoryPending,
    workingDirectoryInvalid: workingDirectoryState.workingDirectoryInvalid,
    workingDirectoryError: workingDirectoryState.workingDirectoryError,
  }, { apiModeConfigured: options.apiModeConfigured });
  const canSend = sendBlocker === null && composer.draft.trim().length > 0;
  // Read after `await` in `answerWaitingQuestion`, where the render-time `composer.draft` is stale.
  const latestComposer = { composer, draft: composer.draft, folders: composer.folders ?? [], attachments: composer.attachments };
  const latestComposerRef = useRef(latestComposer);
  latestComposerRef.current = latestComposer;
  useAttachmentAndAnswerLifetime({ options, composer, state });
  return { setSelection, sendBlocker, canSend, latestComposerRef };
}

/** Agent, model and reasoning compared by value; the resolver returns a fresh object each render. */
function sameSelection({ a, b }: { a: Pick<ChatPaneAgentSelection, 'agentId' | 'model' | 'reasoning'> | null; b: ChatPaneAgentSelection }): boolean {
  return a !== null && a.agentId === b.agentId && a.model === b.model && a.reasoning === b.reasoning;
}

type SelectionScope = {
  conversationId: UseChatPaneOptions['conversationId'];
  selectionControlled: boolean;
  requestedSelection: ChatPaneAgentSelection;
};

function reconcilePendingPicks({ previous, current, picks }: {
  previous: SelectionScope; current: SelectionScope; picks: ChatPaneAgentSelection[];
}): ChatPaneAgentSelection[] | undefined {
  if (previous.conversationId !== current.conversationId || previous.selectionControlled !== current.selectionControlled) return [];
  if (sameSelection({ a: previous.requestedSelection, b: current.requestedSelection })) return undefined;
  // A host can acknowledge earlier picks while a later write is still pending.
  const index = picks.findLastIndex(a => sameSelection({ a, b: current.requestedSelection }));
  return index < 0 ? [] : picks.slice(index + 1);
}

function needsSelectionWrite({ requestedSelection, selection, lastEmittedRef }: {
  requestedSelection: ChatPaneAgentSelection;
  selection: ChatPaneAgentSelection;
  lastEmittedRef: RefObject<ChatPaneAgentSelection | null>;
}): boolean {
  const alreadyEmitted = sameSelection({ a: lastEmittedRef.current, b: selection });
  if (!sameSelection({ a: requestedSelection, b: selection })) return !alreadyEmitted;
  // The host now holds the resolved value, so a later identical normalization is a real change.
  if (alreadyEmitted) lastEmittedRef.current = null;
  return false;
}

function usePaneSelectionChange({ options, controllers }: Pick<PaneEnvironment, 'options' | 'controllers'>, _optional = {}): PaneComposerState['setSelection'] {
  const { composer, requestedSelection, selection, selectedAgent, setInternalSelection, readiness } = controllers;
  const selectionControlled = options.selection !== undefined;
  const setComposerAgent = composer.setAgent;
  // Last value emitted, compared by value: when the resolver drops part of a request for good (an
  // effort the model does not offer), `selection` is a new object every render but the same value.
  const lastEmittedRef = useRef<ChatPaneAgentSelection | null>(null);
  const pendingPicks = useRef<ChatPaneAgentSelection[]>([]);
  const scope = useRef({ conversationId: options.conversationId, selectionControlled, requestedSelection });
  useEffect(() => {
    const current = { conversationId: options.conversationId, selectionControlled, requestedSelection };
    const remaining = reconcilePendingPicks({ previous: scope.current, current, picks: pendingPicks.current });
    scope.current = current;
    if (remaining !== undefined) {
      pendingPicks.current = remaining;
      lastEmittedRef.current = null;
    }
    // Re-rendering with old controlled props must never write their normalization over a pick.
    if (pendingPicks.current.length) return;
    // Provisional rows can omit the saved model. Only a settled catalog can replace it.
    if (!selection.agentId || readiness.reason === 'model-resolving') return;
    setComposerAgent(selection);
    // A pane can send while the catalog is still pending. Nothing is written back until it settles.
    if (selectedAgent?.discoveryPending) return;
    if (!needsSelectionWrite({ requestedSelection, selection, lastEmittedRef })) return;
    lastEmittedRef.current = selection;
    if (!selectionControlled) setInternalSelection(selection);
    options.onSelectionChange?.(selection);
  }, [
    setComposerAgent,
    options.conversationId,
    readiness.reason,
    selectedAgent?.discoveryPending,
    options.onSelectionChange,
    selectionControlled,
    requestedSelection.agentId,
    requestedSelection.model,
    requestedSelection.reasoning,
    selection,
  ]);

  return useCallback((next: ChatPaneAgentSelection) => {
    const validated = pickedSelection({ agents: options.agents, requested: next });
    const previous = pendingPicks.current.at(-1) ?? lastEmittedRef.current ?? requestedSelection;
    if (sameSelection({ a: previous, b: validated })) return;
    if (selectionControlled) {
      pendingPicks.current = pendingPicks.current.filter(a => !sameSelection({ a, b: validated }));
      pendingPicks.current.push(validated);
    }
    lastEmittedRef.current = validated;
    setInternalSelection(validated);
    composer.setAgent(validated);
    options.onSelectionChange?.(validated);
  }, [composer, options.agents, options.onSelectionChange, requestedSelection, selectionControlled, setInternalSelection]);
}

function useAttachmentAndAnswerLifetime({ options, composer, state }: {
  options: UseChatPaneOptions; composer: UseComposerResult; state: PaneState;
}, _optional = {}): void {
  const { setAttachmentError, typedAnswerConversationRef, typedAnswerGenerationRef, batchConversationIdRef, attachmentBatchIdRef } = state;
  // Removing an attachment is how the user makes room after a "total too large" failure, so the
  // failure notice goes with it instead of staying on screen (it still also clears on the next upload).
  const attachmentCountRef = useRef(composer.attachments.length);
  useEffect(() => {
    if (composer.attachments.length < attachmentCountRef.current) setAttachmentError(null);
    attachmentCountRef.current = composer.attachments.length;
  }, [composer.attachments.length]);

  useEffect(() => {
    const previous = typedAnswerConversationRef.current;
    typedAnswerConversationRef.current = options.conversationId;
    // First-turn adoption gives the existing composer its server key; it does not replace it.
    if (previous === options.conversationId || (previous == null && options.conversationId != null)) return;
    typedAnswerGenerationRef.current += 1;
  }, [options.conversationId]);

  // A conversation switch without a remount: adopt the batch of the attachments the composer is
  // about to restore for the new conversation, else start a fresh one so two conversations never
  // share a batch directory (the agent is granted the whole directory, not just the claimed files).
  // An id arriving where there was none is the same conversation finally getting a key — the
  // composer keeps what is staged (see `useComposer`), so the batch stays too.
  useEffect(() => {
    const previousConversationId = batchConversationIdRef.current;
    if (options.conversationId === previousConversationId) return;
    batchConversationIdRef.current = options.conversationId;
    // Files already staged in the opening pane still belong to its upload batch.
    if (previousConversationId == null && (options.hydrateInitialMessages || options.openingDraft)
      && (composer.attachments.length > 0 || state.activeUploadsRef.current.size > 0)) return;
    if (previousConversationId != null) retireSwitchUploads(state);
    const restoredBatchId = readCachedAttachmentBatchId({ conversationId: options.conversationId });
    if (restoredBatchId !== null) {
      attachmentBatchIdRef.current = restoredBatchId;
      return;
    }
    if (previousConversationId == null) return;
    attachmentBatchIdRef.current = createChatLocalId({});
  }, [options.conversationId]);
}

function retireSwitchUploads(state: PaneState): void {
  // A genuine switch retires all upload callbacks from the previous composer generation.
  state.attachmentGenerationRef.current += 1;
  for (const controller of state.activeUploadsRef.current.keys()) controller.abort();
  state.activeUploadsRef.current.clear();
  state.setActiveUploadCount(0);
}

/** Filter during render so a consumed receipt followed by end in the same batch cannot flush twice.
 * Legacy host receipts can replace optimistic IDs; the accepted-input owner retains their aliases.
 * @complexity O(e + q) time and space for receipt events and locally queued inputs.
 */
function unconsumedQueuedInputs({ inputs, messages }: { inputs: QueuedChatInput[]; messages: readonly ChatMessage[] }): QueuedChatInput[] {
  const consumed = new Set<string>();
  for (const message of messages) {
    for (const event of projectAcceptedInputEvents({ events: message.events ?? [] })) {
      const receipt = acceptedInputEvent({ event });
      if (receipt?.data.deliveryState !== 'consumed') continue;
      recordConsumedInputs({ receipt: receipt.data, consumed });
    }
  }
  return inputs.filter(input => !consumed.has(input.liveMessageId ?? input.id));
}

function recordConsumedInputs({ receipt, consumed }: { receipt: AcceptedChatInput & { inputs?: AcceptedChatInput[] }; consumed: Set<string> }): void {
  for (const input of [receipt, ...(receipt.inputs ?? [])]) {
    consumed.add(input.id);
    for (const alias of input.aliases ?? []) consumed.add(alias);
  }
}

/** Module scope so each branch costs 1 cognitive point instead of 2 (nested one level inside
 * `useChatPane` where it used to live as a ternary chain). */
function resolveChatPaneActivity(
  selectedAgent: ChatPaneAgent | undefined,
  conversation: UseConversationResult,
): ChatPaneActivity {
  if (selectedAgent === undefined) return 'unavailable';
  if (conversation.error) return 'failed';
  if (conversation.isStreaming) return 'streaming';
  return 'ready';
}

function usePaneSelection({ options, internalSelection }: {
  options: UseChatPaneOptions; internalSelection: ChatPaneAgentSelection;
}, _optional = {}) {
  const requestedSelection = options.selection ?? internalSelection;
  const resolvedSelection = useMemo(
    () => paneSelectionFor({ agents: options.agents, requested: requestedSelection, agentsLoading: options.agentsLoading }),
    [options.agents, requestedSelection, options.agentsLoading],
  );
  // Inline inventories and controlled selections can be new objects on every render. Keep the
  // normalized value stable so synchronizing it into composer state cannot feed a render loop.
  const selection = useMemo(() => definedProps({ source: {
    agentId: resolvedSelection.agentId,
    model: resolvedSelection.model,
    reasoning: resolvedSelection.reasoning,
  } }), [resolvedSelection.agentId, resolvedSelection.model, resolvedSelection.reasoning]);
  const selectedAgent = options.agents.find((agent) => agent.id === selection.agentId);
  const resolvedReadiness = resolveChatPaneReadiness({ agent: selectedAgent, selection,
    requestedModel: requestedModelFor({ requested: requestedSelection, selection }),
    ...(options.apiModeConfigured === undefined ? {} : { apiModeConfigured: options.apiModeConfigured }),
  });
  const readiness = useMemo(() => resolvedReadiness, [resolvedReadiness.status, resolvedReadiness.reason, selection]);
  useEffect(() => { options.onReadinessChange?.(readiness); }, [readiness, options.onReadinessChange]);
  return { requestedSelection, selection, selectedAgent, readiness };
}

function paneConversationOptions({ options, guard, selection, readiness }: {
  options: UseChatPaneOptions; guard: ReturnType<typeof useUserTextGuard>; selection: ChatPaneAgentSelection; readiness: ChatPaneReadiness;
}, _optional = {}): UseConversationOptions {
  return definedProps({ source: {
    transport: options.transport, report: options.report,
    resolveRetryContext: options.resolveRetryContext,
    // Legacy transport-only hosts have no picker inventory. Pane sends still use sendBlocker;
    // direct conversation sends retain the transport's runtime-default behavior.
    turnReady: !options.conversationLoading && (options.agents.length === 0 || readiness.status === 'ready'),
    redactUserText: options.redactUserText,
    onSecretRedacted: guard.notifyRedaction,
    initialMessages: options.initialMessages,
    hydrateInitialMessages: options.hydrateInitialMessages,
    refreshSignal: options.refreshSignal,
    conversationId: options.conversationId,
    // Keys off an empty string, not `undefined` — `selection.agentId` is always a string (never
    // absent), so only the falsy "no agent selected" case should omit the key.
    agentId: selection.agentId || undefined,
  } });
}

/** What blocks Send right now; optional sendability keys stay absent rather than `undefined`. */
function resolvePaneSendBlocker(
  { model, reasoning, ...state }: Omit<ChatPaneSendability, 'model' | 'reasoning' | 'apiModeConfigured'> & { readonly model: string | undefined; readonly reasoning: string | undefined },
  { apiModeConfigured }: { readonly apiModeConfigured?: boolean | undefined } = {},
): ChatPaneSendBlocker | null {
  return findChatPaneSendBlocker({
    ...(model ? { model } : {}),
    ...(reasoning ? { reasoning } : {}),
    ...state,
    // `exactOptionalPropertyTypes` rejects `apiModeConfigured: undefined` outright, so this stays a
    // ternary rather than routing through `definedProps` — that helper would also make
    // `selectedAgent` optional in its return type (its value type already includes `undefined`),
    // which no longer structurally matches `ChatPaneSendability`'s required `selectedAgent` key.
    ...(apiModeConfigured === undefined ? {} : { apiModeConfigured }),
  });
}
