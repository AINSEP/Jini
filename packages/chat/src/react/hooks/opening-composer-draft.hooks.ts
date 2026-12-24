import { useCallback, useEffect, useRef, useState, type RefObject, type SetStateAction } from 'react';
import type { ChatAttachment } from '../../core/messages.js';
import { readCachedAttachmentBatchId, readCachedFolders, writeCachedAttachmentBatchId, writeCachedDraft, writeCachedFolders } from './composer-draft-cache.js';
import type { OpeningComposerDraft } from './opening-composer-draft.js';
import type { UseComposerOptions } from './useComposer.js';

export function rememberOpeningText(opening: OpeningComposerDraft, text: NonNullable<OpeningComposerDraft['text']>, baseline: string) {
  if (text.draft === baseline) delete opening.text;
  else opening.text = text;
}

export function useAdoptOpeningDraft({ conversationId, openingDraft }: {
  conversationId: UseComposerOptions['conversationId']; openingDraft: OpeningComposerDraft | undefined;
}) {
  useEffect(() => {
    if (!conversationId || !openingDraft || openingDraft.boundConversationId !== undefined) return;
    openingDraft.boundConversationId = conversationId;
    // An untouched field belongs to the saved chat. In particular, an empty opening composer
    // must never erase the draft or folders the person left in that chat.
    const text = openingDraft.text;
    if (text) writeCachedDraft({ conversationId, draft: text.draft }, { origin: text.origin, typed: text.typed });
    if (openingDraft.folders) writeCachedFolders({ conversationId, folders: openingDraft.folders });
  }, [conversationId, openingDraft]);
}


/** Drop the snapshot after the conversation switch and attachment effects have taken ownership. */
export function useConsumeOpeningDraft({ conversationId, openingDraft, attachmentsReady, attachmentCount, pendingCount }: {
  conversationId: UseComposerOptions['conversationId']; openingDraft: OpeningComposerDraft | undefined;
  attachmentsReady: RefObject<string | null | undefined>; attachmentCount: number; pendingCount: number;
}): void {
  useEffect(() => {
    if (!conversationId || openingDraft?.boundConversationId !== conversationId) return;
    delete openingDraft.text;
    delete openingDraft.folders;
    // A pending first upload still owns its batch. It may finish after the transcript loads.
    if (attachmentsReady.current !== conversationId || (pendingCount > 0 && attachmentCount === 0)) return;
    delete openingDraft.attachments;
    delete openingDraft.batchId;
  }, [conversationId, openingDraft, attachmentsReady, attachmentCount, pendingCount]);
}

export function useOpeningAttachments({ conversationId, openingDraft }: {
  conversationId: UseComposerOptions['conversationId']; openingDraft: OpeningComposerDraft | undefined;
}) {
  const [attachments, set] = useState<ChatAttachment[]>(() => openingDraft?.attachments ?? []);
  const attachmentsRef = useRef(attachments);
  const setAttachments = useCallback((action: SetStateAction<ChatAttachment[]>) => {
    const next = typeof action === 'function' ? action(attachmentsRef.current) : action;
    attachmentsRef.current = next;
    // A same-tick switch must see a file as soon as it is staged, before the pane rerenders.
    if (openingDraft && !conversationId && openingDraft.boundConversationId === undefined) {
      if (next.length) openingDraft.attachments = next;
      else delete openingDraft.attachments;
    }
    set(next);
  }, [conversationId, openingDraft]);
  return { attachments, attachmentsRef, setAttachments: openingDraft ? setAttachments : set };
}

/** A pending first upload owns the opening batch until it settles. Restore the saved batch if it failed. */
export function openingAttachmentRestore({ conversationId, openingDraft, attachments, pendingCount, onSavedBatch }: {
  conversationId: string; openingDraft: OpeningComposerDraft | undefined; attachments: readonly ChatAttachment[];
  pendingCount: number; onSavedBatch: ((batchId: string | null) => void) | undefined;
}): 'owned' | 'defer' | 'restore' {
  if (openingDraft?.boundConversationId !== conversationId) return 'restore';
  if (attachments.length > 0) {
    if (openingDraft.batchId) writeCachedAttachmentBatchId({ conversationId, batchId: openingDraft.batchId });
    return 'owned';
  }
  if (pendingCount > 0) return 'defer';
  onSavedBatch?.(readCachedAttachmentBatchId({ conversationId }));
  return 'restore';
}

/** Older ports can hand an active composer its first id without supplying an opening draft owner. */
export function restoreSwitchFolders({ conversationId, opening, openingDraft, folders, setFolders }: {
  conversationId: UseComposerOptions['conversationId']; opening: boolean; openingDraft: OpeningComposerDraft | undefined;
  folders: readonly string[]; setFolders: (folders: string[]) => void;
}): void {
  if (opening && !openingDraft && folders.length > 0) {
    writeCachedFolders({ conversationId, folders });
    return;
  }
  setFolders(readCachedFolders({ conversationId }));
}
