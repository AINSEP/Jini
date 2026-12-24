import { useCallback, useEffect, useRef, useState, type RefObject, type SetStateAction } from 'react';
import type { ChatAttachment } from '../../core/messages.js';
import { readCachedAttachmentBatchId, readCachedAttachments, readCachedFolders, writeCachedAttachmentBatchId, writeCachedAttachments, writeCachedDraft, writeCachedFolders } from './composer-draft-cache.js';
import type { OpeningComposerDraft } from './opening-composer-draft.js';
import type { UseComposerOptions } from './useComposer.js';

export function rememberOpeningText(opening: OpeningComposerDraft, text: NonNullable<OpeningComposerDraft['text']>, baseline: string) {
  if (text.draft === baseline) delete opening.text;
  else opening.text = text;
}

/** Keep the temporary entry until the ordinary cache has durably accepted its replacement. */
export function writeOpeningAwareText(conversationId: UseComposerOptions['conversationId'], opening: OpeningComposerDraft | undefined, text: NonNullable<OpeningComposerDraft['text']>): boolean {
  const { draft, origin, typed } = text;
  const saved = writeCachedDraft({ conversationId: conversationId ?? opening?.storageId, draft }, { origin, typed });
  if (saved && conversationId && opening?.boundConversationId === conversationId && opening.storageId) {
    writeCachedDraft({ conversationId: opening.storageId, draft: '' });
  }
  return saved;
}

export function writeOpeningAwareFolders(conversationId: UseComposerOptions['conversationId'], opening: OpeningComposerDraft | undefined, folders: readonly string[]): boolean {
  const saved = writeCachedFolders({ conversationId: conversationId ?? opening?.storageId, folders });
  if (saved && conversationId && opening?.boundConversationId === conversationId && opening.storageId) {
    writeCachedFolders({ conversationId: opening.storageId, folders: [] });
  }
  return saved;
}

export function writeOpeningAwareAttachments(conversationId: string, opening: OpeningComposerDraft | undefined, attachments: readonly ChatAttachment[]): boolean {
  const saved = writeCachedAttachments({ conversationId, attachments });
  if (saved && opening?.boundConversationId === conversationId && opening.storageId) {
    writeCachedAttachments({ conversationId: opening.storageId, attachments: [] });
  }
  return saved;
}

export function useAdoptOpeningDraft({ conversationId, openingDraft, flushDraft }: {
  conversationId: UseComposerOptions['conversationId']; openingDraft: OpeningComposerDraft | undefined; flushDraft: () => void;
}) {
  useEffect(() => {
    if (!conversationId || !openingDraft || openingDraft.boundConversationId !== undefined) return;
    flushDraft();
    openingDraft.boundConversationId = conversationId;
    // An untouched field belongs to the saved chat. In particular, an empty opening composer
    // must never erase the draft or folders the person left in that chat.
    const text = openingDraft.text;
    if (text) writeOpeningAwareText(conversationId, openingDraft, text);
    if (openingDraft.folders) writeOpeningAwareFolders(conversationId, openingDraft, openingDraft.folders);
  }, [conversationId, openingDraft, flushDraft]);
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
  conversationId: UseComposerOptions['conversationId']; openingDraft: OpeningComposerDraft | undefined; attachments: readonly ChatAttachment[];
  pendingCount: number; onSavedBatch: ((batchId: string | null) => void) | undefined;
}): 'owned' | 'defer' | 'restore' {
  if (!conversationId || openingDraft?.boundConversationId !== conversationId) return 'restore';
  if (attachments.length > 0) {
    if (openingDraft.batchId) writeCachedAttachmentBatchId({ conversationId, batchId: openingDraft.batchId });
    return 'owned';
  }
  if (pendingCount > 0) return 'defer';
  onSavedBatch?.(readCachedAttachmentBatchId({ conversationId }));
  return 'restore';
}

export function readOpeningAttachmentSource(composerId: string, temporaryId: string | undefined) {
  const pending = readCachedAttachments({ conversationId: temporaryId });
  if (temporaryId && pending?.length) return { id: temporaryId, attachments: pending };
  const saved = readCachedAttachments({ conversationId: composerId });
  return saved?.length ? { id: composerId, attachments: saved } : null;
}

export function restoreOpeningAttachmentBatch({ sourceId, composerId, openingDraft, onSavedOpeningBatch }: {
  sourceId: string; composerId: string; openingDraft: OpeningComposerDraft | undefined;
  onSavedOpeningBatch: UseComposerOptions['onSavedOpeningBatch'];
}): void {
  const batchId = readCachedAttachmentBatchId({ conversationId: sourceId });
  if (!batchId) return;
  if (sourceId !== composerId) writeCachedAttachmentBatchId({ conversationId: composerId, batchId });
  if (openingDraft?.storageId === sourceId) {
    openingDraft.batchId = batchId;
    onSavedOpeningBatch?.(batchId);
  }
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
