import { useCallback } from 'react';
import type { ChatAttachment, RunContext } from '@jini-ai/chat';
import { acceptedInputUserEvent, projectAcceptedInputEvents, type AcceptedChatInput } from '../../../../core/accepted-input.js';
import { joinInputProvenance, joinMessageOrigins, type ChatInputProvenance, type ChatMessageOrigin } from '../../../../core/message-origin.js';
import type { UserTextRedaction } from '../../../../core/user-text-redaction.js';
import { availableMessageId } from '../../../hooks/available-message-id.js';
import { preparedQueueText } from '../../../hooks/prepared-queue-text.js';
import { cacheAttachmentPreviewSource } from '../../../hooks/attachment-preview-cache.js';
import { writeCachedAttachmentBatchId } from '../../../hooks/composer-draft-cache.js';
import { definedProps } from '../../../util/defined-props.js';
import { describeChatPaneSendBlocker, isChatPaneQueueableBlocker, type ChatPaneSendBlocker } from '../rules.js';
import type { ChatPaneAttachmentUploadOptions, ChatPaneRunContext, ChatPaneRunContextInput } from '../types.js';
import { createChatLocalId } from './chat-pane-local-id.js';
import type { PaneEnvironment, QueuedChatInput } from './chat-pane-state.hooks.js';
import type { UseChatPaneResult } from './useChatPane.hooks.js';
import { beginQueueSend } from './queue-memory.js';
import { hydratedQueueScope, removeStoredQueueIds, savedQueueId } from './queue-storage.js';
import { useQueuedMessages } from './useQueuedMessages.hooks.js';

export interface PanePrompt {
  addAttachments: UseChatPaneResult['addAttachments'];
  recordAcceptedInput: ReturnType<typeof useRecordAcceptedInput>;
  consumeDeliveredAttachments: ReturnType<typeof useConsumeDeliveredAttachments>;
  restoreQueuedDraft: ReturnType<typeof useRestoreQueuedDraft>;
  sendGuardedPrompt: ReturnType<typeof useGuardedPrompt>;
  discardQueuedUploads: ReturnType<typeof useDiscardQueuedUploads>;
  queueActions: ReturnType<typeof useQueuedMessages>;
  sendPrompt: UseChatPaneResult['sendPrompt'];
  sendComposerPrompt: ReturnType<typeof useComposerPrompt>;
}

export function usePanePrompt(environment: PaneEnvironment, _optional = {}): PanePrompt {
  const addAttachments = usePaneUploads(environment);
  const recordAcceptedInput = useRecordAcceptedInput(environment);
  const consumeDeliveredAttachments = useConsumeDeliveredAttachments(environment);
  const restoreQueuedDraft = useRestoreQueuedDraft(environment);
  const restoreRefusedDraft = useRestoreRefusedDraft(environment);
  const finishPromptSend = useFinishPromptSend({ ...environment, consumeDeliveredAttachments, restoreQueuedDraft, restoreRefusedDraft });
  const sendGuardedPrompt = useGuardedPrompt({ ...environment, recordAcceptedInput, finishPromptSend });
  const discardQueuedUploads = useDiscardQueuedUploads(environment);
  const sendQueuedInput = useSendQueuedInput(environment);
  const queueActions = usePaneQueueActions({ ...environment, sendQueuedInput, discardQueuedUploads });
  const sendPrompt = usePaneSendPrompt({ guard: environment.state.guard, sendGuardedPrompt, queueActions });
  const sendComposerPrompt = useComposerPrompt({ ...environment, sendGuardedPrompt, restoreRefusedDraft });
  return { addAttachments, recordAcceptedInput, consumeDeliveredAttachments, restoreQueuedDraft, sendGuardedPrompt,
    discardQueuedUploads, queueActions, sendPrompt, sendComposerPrompt };
}

function usePaneUploads({ options, state, controllers }: PaneEnvironment, _optional = {}): UseChatPaneResult['addAttachments'] {
  const { submittedComposerRef, attachmentGenerationRef, attachmentBatchIdRef, batchConversationIdRef, activeUploadsRef,
    mountedRef, queuedUploadOwnersRef, setQueuedInputs, setActiveUploadCount, setAttachmentError } = state;
  const { composer } = controllers;
  return useCallback(async (files: File[]) => {
    if (files.length === 0 || options.uploadAttachments === undefined) return;
    // MOVE: A new upload is a fresh submission, including before its first attachment resolves.
    submittedComposerRef.current = null;
    const generation = attachmentGenerationRef.current;
    const batchId = attachmentBatchIdRef.current;
    if (options.openingDraft && options.conversationId == null) options.openingDraft.batchId = batchId;
    const controller = new AbortController();
    const { queueOwner, assignOwner } = watchUploadOwner(controller.signal);
    activeUploadsRef.current.set(controller, { names: files.map(file => file.name), assignOwner });
    setActiveUploadCount(activeUploadsRef.current.size);
    setAttachmentError(null);
    try {
      await uploadAttachmentBatch(files, {
        upload: options.uploadAttachments,
        signal: controller.signal,
        batchId,
        queueOwner,
        stillWanted: () => mountedRef.current
          && !controller.signal.aborted
          && generation === attachmentGenerationRef.current,
        // Caches the original `File` right here, at the one point this closure has both it and the
        // resulting `ChatAttachment` paired — mirrors `useComposer.ts`'s own `addAttachments`, which
        // does the same pairing for its (separate, currently unused-in-production) upload path. See
        // `attachment-preview-cache.ts`'s module doc for why this is the only place that copy can
        // ever be captured.
        onAttachment: (attachment, file) => {
          // Recorded before staging so the cache entry that persists this attachment carries its
          // batch, which is what lets a later mount restore the batch along with the attachment.
          writeCachedAttachmentBatchId({ conversationId: batchConversationIdRef.current, batchId });
          const inputId = queuedUploadOwnersRef.current.get(controller);
          if (inputId === undefined) composer.addAttachment(attachment);
          else setQueuedInputs(inputs => attachQueuedInput({ inputs, inputId, attachment }));
          if (file) cacheAttachmentPreviewSource({ path: attachment.path, file });
        },
        onError: setAttachmentError,
      });
    } finally {
      assignOwner(undefined);
      queuedUploadOwnersRef.current.delete(controller);
      if (activeUploadsRef.current.delete(controller) && mountedRef.current) {
        setActiveUploadCount(activeUploadsRef.current.size);
      }
    }
  }, [composer, options.conversationId, options.openingDraft, options.uploadAttachments]);
}

/** The uploader can observe the first assignment even after its pane starts switching away. */
function watchUploadOwner(signal: AbortSignal) {
  type Owner = Awaited<ChatPaneAttachmentUploadOptions['queueOwner']>;
  let resolveOwner!: (owner: Owner) => void;
  const queueOwner = new Promise<Owner>(resolve => { resolveOwner = resolve; });
  const onAbort = () => resolveOwner(undefined);
  signal.addEventListener('abort', onAbort, { once: true });
  return { queueOwner, assignOwner: (owner: Owner) => {
    signal.removeEventListener('abort', onAbort);
    resolveOwner(owner);
  } };
}

/** Acceptance is the only writer of local recall and optimistic in-run bubbles. */
function useRecordAcceptedInput({ state, controllers }: PaneEnvironment, _optional = {}) {
  const { submittedComposerRef } = state;
  const { composer, conversation } = controllers;
  return useCallback((
    { inputs, bubble }: { inputs: AcceptedChatInput[]; bubble?: { text: string; toolUseId?: string; afterInputId?: string; atEventCount?: number } },
    { receipt = 'optimistic', preserveComposer = false }: { receipt?: 'optimistic' | 'accepted'; preserveComposer?: boolean } = {},
  ) => {
    composer.history?.record({ inputs });
    if (!preserveComposer) submittedComposerRef.current = composer;
    if (bubble === undefined) return;
    conversation.setMessages(messages => {
      const last = messages.at(-1);
      if (last?.role !== 'assistant') return messages;
      const { atEventCount, ...eventBubble } = bubble;
      const event = acceptedInputUserEvent({ input: { id: inputs[0]!.id, text: bubble.text,
        ...(inputs[0]!.deliveryState ? { deliveryState: inputs[0]!.deliveryState } : {}) },
        inputs, ...eventBubble }, { receipt });
      const events = last.events ?? [];
      const position = atEventCount ?? events.length;
      return [...messages.slice(0, -1), { ...last,
        events: projectAcceptedInputEvents({ events: [...events.slice(0, position), event, ...events.slice(position)] }) }];
    });
  }, [composer, conversation.setMessages]);
}

/** Both accepted send paths consume the sent files and rotate the same upload batch. */
function useConsumeDeliveredAttachments({ state, composerState }: PaneEnvironment, _optional = {}) {
  const { activeUploadsRef, attachmentBatchIdRef } = state;
  const { latestComposerRef } = composerState;
  return useCallback(({ attachments, queued = false }: { attachments: ChatAttachment[]; queued?: boolean }, _options = {}) => {
    const composer = latestComposerRef.current;
    // Queued files already left the composer. A matching path may belong to a newer draft.
    if (queued) {
      if (composer.attachments.length === 0 && activeUploadsRef.current.size === 0 && attachments.length > 0) {
        attachmentBatchIdRef.current = createChatLocalId({});
      }
      return;
    }
    for (const attachment of attachments) composer.composer.removeAttachment(attachment.path);
    if (deliveredEveryStagedAttachment({
      sent: attachments, staged: latestComposerRef.current.attachments, activeUploadCount: activeUploadsRef.current.size,
    })) attachmentBatchIdRef.current = createChatLocalId({});
  }, []);
}

/** A rejected queue flush restores its captured files for an honest retry. */
function useRestoreQueuedDraft({ composerState }: PaneEnvironment, _optional = {}) {
  const { latestComposerRef } = composerState;
  return useCallback((
    { inputs, text, attachments }: { inputs: AcceptedChatInput[] | undefined; text: string; attachments: ChatAttachment[] }, _options = {},
  ) => {
    if (inputs === undefined) return;
    latestComposerRef.current.composer.addFolders({ folders: inputs.flatMap(input => input.folders ?? []) });
    restoreQueuedText({ inputs, text, latest: latestComposerRef.current });
    const staged = new Set(latestComposerRef.current.attachments.map(attachment => attachment.path));
    for (const attachment of attachments) {
      if (!staged.has(attachment.path)) latestComposerRef.current.composer.addAttachment(attachment);
    }
  }, []);
}

/** A refused send only refills a composer that is still empty, so it cannot overwrite new typing. */
function useRestoreRefusedDraft({ state, composerState }: PaneEnvironment, _optional = {}) {
  const { refusedSendRef } = state;
  const { latestComposerRef } = composerState;
  return useCallback((
    { redaction, draft, origin, provenance, attachments, folders = [] }: {
      redaction: UserTextRedaction; draft: string; origin: ChatMessageOrigin; provenance?: ChatInputProvenance | undefined; attachments: ChatAttachment[]; folders?: string[];
    }, _options = {},
  ) => {
    refusedSendRef.current = { redaction, draft, origin, provenance, attachments, folders };
    latestComposerRef.current.composer.addFolders({ folders });
    if (latestComposerRef.current.draft.trim() !== '' || latestComposerRef.current.attachments.length > 0) return;
    restoreComposerText({ composer: latestComposerRef.current.composer, draft, origin, provenance });
    for (const attachment of attachments) latestComposerRef.current.composer.addAttachment(attachment);
  }, []);
}

function useFinishPromptSend({ state, composerState, consumeDeliveredAttachments, restoreQueuedDraft, restoreRefusedDraft }: PaneEnvironment & {
  consumeDeliveredAttachments: ReturnType<typeof useConsumeDeliveredAttachments>;
  restoreQueuedDraft: ReturnType<typeof useRestoreQueuedDraft>;
  restoreRefusedDraft: ReturnType<typeof useRestoreRefusedDraft>;
}, _optional = {}) {
  const { refusedSendRef } = state;
  const { latestComposerRef } = composerState;
  return useCallback((
    { accepted, inputs, redaction, origin, provenance, submittedDraft, attachments, composerDraft, folders }: {
      accepted: boolean; inputs: AcceptedChatInput[] | undefined; redaction: UserTextRedaction; origin: ChatMessageOrigin; provenance?: ChatInputProvenance | undefined;
      submittedDraft: string; attachments: ChatAttachment[]; composerDraft: string | undefined; folders: string[];
    }, _options = {},
  ) => {
    if (!accepted) {
      if (composerDraft === undefined) restoreQueuedDraft({ inputs, text: redaction.text, attachments });
      else restoreRefusedDraft({ redaction, draft: composerDraft, origin, provenance, attachments, folders });
      return;
    }
    refusedSendRef.current = null;
    // A composer send emptied the composer when it started; what is there now was typed since.
    if (composerDraft === undefined && inputs === undefined && latestComposerRef.current.draft === submittedDraft) {
      latestComposerRef.current.composer.setDraft('');
      latestComposerRef.current.composer.closeMention();
    }
    // Composer/queued sends already took these references. A later pick, even of the same path,
    // belongs to the next draft and must survive this send's asynchronous acceptance.
    if (composerDraft === undefined && inputs === undefined) {
      for (const path of folders) latestComposerRef.current.composer.removeFolder({ path });
    }
    consumeDeliveredAttachments({ attachments, queued: inputs !== undefined });
  }, [consumeDeliveredAttachments, restoreQueuedDraft, restoreRefusedDraft]);
}

/** Queued inputs carry their own origins; only a composer send passes one, so anything else is code. */
function promptOrigin({ inputs, sentOrigin }: { inputs: AcceptedChatInput[] | undefined; sentOrigin: ChatMessageOrigin | undefined }) {
  return joinMessageOrigins({ origins: inputs ? inputs.map(input => input.origin) : [sentOrigin] });
}

/** A composer draft was already taken before sending. Only a refusal puts its text back. */
function currentPrompt(state: PaneEnvironment['state'], generation: number): boolean {
  return state.mountedRef.current && generation === state.typedAnswerGenerationRef.current;
}

function settleReservedRefusal(accepted: boolean, onAccepted?: () => void, onRefused?: () => void): void {
  if (accepted || !onAccepted) return;
  if (!onRefused) throw new Error('Queued turn was not accepted.');
  onRefused();
}

// Empty attachment arrays remain absent at the transport boundary.
function presentItems<T>(items: T[]): T[] | undefined {
  return items.length ? items : undefined;
}

function useGuardedPrompt({ options, state, controllers, composerState, recordAcceptedInput, finishPromptSend }: PaneEnvironment & {
  recordAcceptedInput: ReturnType<typeof useRecordAcceptedInput>;
  finishPromptSend: ReturnType<typeof useFinishPromptSend>;
}, _optional = {}) {
  const { startingPromptRef, typedAnswerGenerationRef } = state;
  const { latestComposerRef, sendBlocker } = composerState;
  const { composer, conversation, selection, workingDirectoryState } = controllers;
  return useCallback(async (
    { redaction, inputs, continueAfterAssistantId, onTransportAccepted, onTransportRefused, origin: sentOrigin, provenance: sentProvenance, attachments = composer.attachments, composerDraft, folders = turnFolders({ inputs }, { composerFolders: composer.folders }), preserveComposer = false }: {
      redaction: UserTextRedaction; inputs?: AcceptedChatInput[]; continueAfterAssistantId?: string; onTransportAccepted?: () => void; onTransportRefused?: () => void; origin?: ChatMessageOrigin; provenance?: ChatInputProvenance | undefined; attachments?: ChatAttachment[]; composerDraft?: string; folders?: string[]; preserveComposer?: boolean;
    }, _options = {},
  ) => {
    const trimmed = redaction.text.trim();
    assertPromptSendable({ trimmed, sendBlocker });
    if (startingPromptRef.current) return;
    startingPromptRef.current = true;
    const generation = typedAnswerGenerationRef.current;
    const submittedDraft = latestComposerRef.current.draft;
    const origin = promptOrigin({ inputs, sentOrigin });
    const provenance = inputs ? joinInputProvenance({ inputs }) : sentProvenance;
    try {
      const context = resolveRunContext({ context: options.runContext,
        input: { prompt: trimmed, selection, workingDirectory: workingDirectoryState.workingDirectory, origin, ...provenance } });
      options.onActivityChange?.('queued');
      let accepted = false;
      await conversation.sendMessage(trimmed, definedProps({ source: {
        secretRedaction: transportSecretRedaction({ redaction }),
        agentId: selection.agentId,
        attachments: presentItems(attachments),
        context,
        folders: presentItems(folders),
        acceptedInputs: inputs,
        provenance: sentProvenance,
        continueAfterAssistantId,
        onAccepted: ({ inputs: acceptedInputs }: { inputs: AcceptedChatInput[] }) => {
          accepted = true;
          onTransportAccepted?.();
          if (currentPrompt(state, generation)) recordAcceptedInput({ inputs: acceptedInputs }, { preserveComposer });
        },
      } }));
      if (!currentPrompt(state, generation)) return;
      // A reserved batch still owns its files and text. The caller decides how to recover it.
      settleReservedRefusal(accepted, onTransportAccepted, onTransportRefused);
      if (!preserveComposer) finishPromptSend({ accepted, inputs, redaction, origin, provenance, submittedDraft, attachments, composerDraft, folders });
    } finally { startingPromptRef.current = false; }
  }, [composer, conversation, options.onActivityChange, options.runContext, recordAcceptedInput, finishPromptSend,
    selection, sendBlocker, workingDirectoryState.workingDirectory]);
}

function useDiscardQueuedUploads({ state }: PaneEnvironment, _optional = {}) {
  const { queuedUploadOwnersRef, activeUploadsRef, setActiveUploadCount } = state;
  /** Abort only uploads owned by the removed inputs; late completions must not refill the composer. */
  return useCallback(({ id }: { id?: string }, _options = {}) => {
    for (const [controller, owner] of queuedUploadOwnersRef.current) {
      if (id !== undefined && owner !== id) continue;
      controller.abort();
      activeUploadsRef.current.delete(controller);
      queuedUploadOwnersRef.current.delete(controller);
    }
    setActiveUploadCount(activeUploadsRef.current.size);
  }, []);
}

function useSendQueuedInput({ options, state, controllers, composerState }: PaneEnvironment, _optional = {}) {
  const { activeUploadsRef, startingPromptRef, guard } = state;
  const { sendBlocker } = composerState;
  const { conversation, selection, workingDirectoryState } = controllers;
  return useCallback(async ({ input }: { input: AcceptedChatInput & Pick<QueuedChatInput, 'restored' | 'storedId'> }, _options = {}) => {
    const blocker = isChatPaneQueueableBlocker({ blocker: sendBlocker }) ? null : sendBlocker;
    const outgoing = outgoingInput(input, guard.redact, conversation.messages);
    const saved = hydratedQueueScope(state, options);
    assertPromptSendable({ trimmed: outgoing.text.trim(), sendBlocker: blocker });
    if (activeUploadsRef.current.size > 0) throw new Error('Attachments are still uploading. Retry Send now.');
    if (startingPromptRef.current) throw new Error('Another message is still being sent. Retry Send now.');
    startingPromptRef.current = true;
    const settle = beginQueueSend({ memory: options.queueMemory, conversationId: options.conversationId, ids: new Set([input.id]) });
    try {
      const context = resolveRunContext({ context: options.runContext,
        input: { prompt: outgoing.text, selection, workingDirectory: workingDirectoryState.workingDirectory,
          origin: joinMessageOrigins({ origins: [input.origin] }), ...joinInputProvenance({ inputs: [outgoing] }) } });
      let accepted = false;
      options.onActivityChange?.('queued');
      await conversation.sendMessage(outgoing.text, {
        ...definedProps({ source: {
          acceptedInputs: [outgoing], attachments: input.attachments, folders: input.folders,
          secretRedaction: outgoing.secretRedaction, agentId: selection.agentId, context,
          onAccepted: () => {
            accepted = true;
            settle({ accepted: true });
            if (saved) removeStoredQueueIds(saved.storage, saved.id, new Set([savedQueueId(input)]));
          },
        } }),
        ...(input.restored ? { [preparedQueueText]: true } : {}),
      });
      if (!accepted) throw new Error('Queued message was not accepted. Retry Send now.');
    } finally { settle({ accepted: false }); startingPromptRef.current = false; }
  }, [conversation.messages, conversation.sendMessage, guard.redact, options.conversationId, options.queueMemory, options.queueStorage, options.onActivityChange, options.runContext, selection,
    sendBlocker, workingDirectoryState.workingDirectory]);
}

function usePaneQueueActions({ options, controllers, state, composerState, queue, sendQueuedInput, discardQueuedUploads }: PaneEnvironment & {
  discardQueuedUploads: ReturnType<typeof useDiscardQueuedUploads>;
  sendQueuedInput: ReturnType<typeof useSendQueuedInput>;
}, _optional = {}) {
  const { activeUploadsRef, setQueuedInputs, attachmentError, startingPromptRef, deliveringTypedAnswerRef } = state;
  const { sendBlocker } = composerState;
  const { queuedInputs } = queue;
  const { conversation } = controllers;
  /** Only unsent inputs own removable uploads; daemon-accepted fallback copies stay private. */
  const removeQueuedInput = useCallback(({ id }: { id: string }, _options = {}) => {
    discardQueuedUploads({ id });
    setQueuedInputs(inputs => inputs.filter(input => input.id !== id));
  }, [discardQueuedUploads]);
  const useQueuedMessagesHook = options.useQueuedMessagesHook ?? useQueuedMessages;
  // Actions from a prior scope cannot reserve or retire rows during hydration.
  const inScope = state.queuedStorageRef.current === options.queueStorage && state.queuedConversationIdRef.current === options.conversationId;
  const queueActions = useQueuedMessagesHook({ inputs: inScope ? queuedInputs : [], reporter: options.reporter, conversationId: options.conversationId, storageOwner: options.queueStorage,
    ready: () => !options.disabled && activeUploadsRef.current.size === 0 && attachmentError === null
      && !startingPromptRef.current && !deliveringTypedAnswerRef.current
      && (sendBlocker === null || isChatPaneQueueableBlocker({ blocker: sendBlocker })),
    stopCurrentReply: conversation.cancelAndWait, sendInput: sendQueuedInput, removeInput: removeQueuedInput });
  return queueActions;
}

function usePaneSendPrompt({ guard, sendGuardedPrompt, queueActions }: {
  guard: PaneEnvironment['state']['guard']; sendGuardedPrompt: ReturnType<typeof useGuardedPrompt>;
  queueActions: ReturnType<typeof useQueuedMessages>;
}, _optional = {}): UseChatPaneResult['sendPrompt'] {
  return useCallback(async (prompt: string) => {
    if (queueActions.isReserved()) throw new Error('A queued message action is pending. Retry when it settles.');
    await sendGuardedPrompt({ redaction: guard.redact({ text: prompt.trim() }, {}) });
  }, [guard.redact, sendGuardedPrompt, queueActions]);
}

// The composer empties on send; the text waits here until the start is accepted or refused.
function useComposerPrompt({ state, composerState, sendGuardedPrompt, restoreRefusedDraft }: PaneEnvironment & {
  sendGuardedPrompt: ReturnType<typeof useGuardedPrompt>;
  restoreRefusedDraft: ReturnType<typeof useRestoreRefusedDraft>;
}, _optional = {}) {
  const { guard, startingPromptRef } = state;
  const { sendBlocker, latestComposerRef } = composerState;
  return useCallback(async (prompt: string, { origin, provenance }: { origin: ChatMessageOrigin; provenance?: ChatInputProvenance | undefined }) => {
    if (sendBlocker !== null || startingPromptRef.current) return;
    const draft = latestComposerRef.current.draft;
    const attachments = latestComposerRef.current.attachments;
    const folders = latestComposerRef.current.folders;
    for (const path of folders) latestComposerRef.current.composer.removeFolder({ path });
    // A host may refuse before React commits the cleared composer. Keep the refs in step so
    // refusal restoration sees the taken inputs, while a later render still owns new typing.
    latestComposerRef.current.draft = '';
    latestComposerRef.current.composer.setDraft('');
    latestComposerRef.current.composer.closeMention();
    for (const attachment of attachments) latestComposerRef.current.composer.removeAttachment(attachment.path);
    latestComposerRef.current.attachments = [];
    const redaction = guard.redact({ text: prompt.trim() }, {});
    try {
      await sendGuardedPrompt({ redaction, origin, provenance, attachments, folders, composerDraft: draft });
    } catch (error) {
      // A host hook that throws (run context, activity) must not cost the typed text either.
      restoreRefusedDraft({ redaction, draft, origin, provenance, attachments, folders });
      throw error;
    }
  }, [guard.redact, restoreRefusedDraft, sendBlocker, sendGuardedPrompt]);
}

/** Puts text back with the origin it had; a host-made controller without that can only write it as code. */
function restoreComposerText({ composer, draft, origin, provenance }: {
  composer: UseChatPaneResult['composer']; draft: string; origin: ChatMessageOrigin; provenance?: ChatInputProvenance | undefined;
}, _options = {}): void {
  if (composer.restoreDraft) composer.restoreDraft({ draft, origin, provenance });
  else composer.setDraft(draft);
}

/** Queued text goes back in front of the current draft; the result is the person's only if all of it is. */
function restoreQueuedText({ inputs, text, latest }: {
  inputs: AcceptedChatInput[]; text: string; latest: { composer: UseChatPaneResult['composer']; draft: string };
}, _options = {}): void {
  const current = latest.draft ? [latest.composer.readDraftOrigin?.()] : [];
  const origin = joinMessageOrigins({ origins: [...inputs.map(input => input.origin), ...current] });
  const provenance = joinInputProvenance({
    inputs: [...inputs, { text: latest.draft, ...latest.composer.readDraftProvenance?.() }],
  });
  restoreComposerText({ composer: latest.composer, draft: [text, latest.draft].filter(Boolean).join('\n\n'), origin, provenance });
}

function resolveRunContext(
  { context, input }: { context: ChatPaneRunContext | undefined; input: ChatPaneRunContextInput }, _options = {},
): RunContext | undefined {
  return typeof context === 'function' ? context(input) : context;
}

function assertPromptSendable(
  { trimmed, sendBlocker }: { trimmed: string; sendBlocker: ChatPaneSendBlocker | null },
  _options = {},
): void {
  if (!trimmed) throw new Error('cannot send: the prompt is empty');
  if (sendBlocker !== null) throw new Error(`cannot send: ${describeChatPaneSendBlocker(sendBlocker)}`);
}

/**
 * Whether a delivered mid-run turn took every staged attachment with it, so the next staged file
 * starts a fresh upload batch. Not while an upload is still landing: that file joins this batch.
 *
 * @complexity O(s * t) over the staged and sent attachments (both a handful).
 */
function deliveredEveryStagedAttachment(
  { sent, staged, activeUploadCount }: {
    sent: readonly ChatAttachment[];
    staged: readonly ChatAttachment[];
    activeUploadCount: number;
  },
): boolean {
  if (activeUploadCount > 0 || sent.length === 0) return false;
  return staged.every(attachment => sent.some(item => item.path === attachment.path));
}

/**
 * Runs one attachment upload and, unless superseded/unmounted/aborted by the time it resolves,
 * hands the results (or error) to the caller's effects. Concurrent by design — unlike
 * {@link useLatestOperation}'s latest-wins model, several batches may be in flight at once
 * (`addAttachments`'s `activeUploadsRef` is a `Map`, not a single slot) — so this takes an explicit
 * `stillWanted()` check per attempt rather than a shared generation token.
 *
 * Zips each resolved `ChatAttachment` back to the `File` at its same index before calling
 * `onAttachment`, same assumption `useComposer.ts`'s own `addAttachments` documents ("resolves 1:1
 * with files, in order, on success") — `effects.upload`'s one shipped implementation
 * (`create-daemon-attachment-uploader.ts`) either returns one attachment per input file or throws,
 * so the arrays are always the same length on the success path this runs. `file` is passed through
 * as possibly `undefined` rather than asserted, so a non-conforming custom `uploadAttachments` host
 * prop degrades to "attachment staged, preview not cached" instead of throwing.
 */
async function uploadAttachmentBatch(
  files: File[],
  effects: {
    upload: (files: File[], options: ChatPaneAttachmentUploadOptions) => Promise<ChatAttachment[]>;
    signal: AbortSignal;
    batchId: string;
    queueOwner: NonNullable<ChatPaneAttachmentUploadOptions['queueOwner']>;
    stillWanted: () => boolean;
    onAttachment: (attachment: ChatAttachment, file: File | undefined) => void;
    onError: (error: Error) => void;
  },
): Promise<void> {
  try {
    const uploaded = await effects.upload(files, { signal: effects.signal, batchId: effects.batchId, queueOwner: effects.queueOwner });
    if (!effects.stillWanted()) return;
    uploaded.forEach((attachment, index) => effects.onAttachment(attachment, files[index]));
  } catch (error) {
    if (!effects.stillWanted()) return;
    effects.onError(error instanceof Error ? error : new Error(String(error)));
  }
}

/** Folders a send carries: those of the accepted inputs it delivers, else the composer's own. */
function turnFolders(
  { inputs }: { inputs: AcceptedChatInput[] | undefined },
  { composerFolders }: { composerFolders?: string[] | undefined } = {},
): string[] {
  return inputs ? inputs.flatMap(input => input.folders ?? []) : composerFolders ?? [];
}

/** The transport's secret-redaction flag for a send; absent when nothing was redacted. */
function transportSecretRedaction({ redaction }: { redaction: UserTextRedaction }, _options = {}) {
  return redaction.secretRedacted ? { secretRedacted: true as const, count: redaction.count } : undefined;
}

function attachQueuedInput({ inputs, inputId, attachment }: { inputs: QueuedChatInput[]; inputId: string; attachment: ChatAttachment }): QueuedChatInput[] {
  return inputs.map(input => input.id === inputId ? { ...input, attachments: [...input.attachments, attachment] } : input);
}

// Keep recovery labels local to the queue, including when the host records accepted inputs.
function outgoingInput(input: AcceptedChatInput & Pick<QueuedChatInput, 'restored' | 'storedId'>,
  redact: PaneEnvironment['state']['guard']['redact'], messages: PaneEnvironment['controllers']['conversation']['messages']): AcceptedChatInput & Pick<QueuedChatInput, 'storedId'> {
  if (!input.restored) return input;
  const redaction = redact({ text: input.text }, {});
  const secretRedaction = transportSecretRedaction({ redaction }) ?? input.secretRedaction;
  // A host can update its transcript after the queue has hydrated.
  const id = availableMessageId(input.id, new Set(messages.map(message => message.id)));
  // The receipt keeps the saved id, so a failed cleanup cannot offer this entry again.
  const saved = savedQueueId(input);
  return { id, text: redaction.text, ...joinInputProvenance({ inputs: [input] }), ...(secretRedaction ? { secretRedaction } : {}),
    ...(id === saved ? {} : { storedId: saved }) };
}
