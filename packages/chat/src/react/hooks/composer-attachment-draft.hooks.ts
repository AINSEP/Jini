import { useEffect, type Dispatch, type RefObject, type SetStateAction } from 'react';
import type { ChatAttachment } from '../../core/messages.js';
import { writeCachedAttachmentBatchId, writeCachedAttachments } from './composer-draft-cache.js';
import { openingAttachmentRestore, readOpeningAttachmentSource, restoreOpeningAttachmentBatch, writeOpeningAwareAttachments } from './opening-composer-draft.hooks.js';
import type { OpeningComposerDraft } from './opening-composer-draft.js';
import type { UseComposerOptions } from './useComposer.js';

export function useRestoreComposerAttachments({
  conversationId, setAttachments, validateAttachmentsRef, attachmentsHydratedForRef, openingDraft, openingUploadCount, attachmentsRef, onSavedOpeningBatch,
}: {
  conversationId: UseComposerOptions['conversationId'];
  setAttachments: Dispatch<SetStateAction<ChatAttachment[]>>;
  validateAttachmentsRef: { current: UseComposerOptions['validateAttachments'] };
  attachmentsHydratedForRef: { current: string | null | undefined };
  openingDraft: OpeningComposerDraft | undefined;
  openingUploadCount: number;
  attachmentsRef: RefObject<ChatAttachment[]>;
  onSavedOpeningBatch: UseComposerOptions['onSavedOpeningBatch'];
}): void {
  // Restores previously staged attachments, but only ones the host confirms still exist. Without a
  // validator this does nothing at all: attachment persistence stays off and only the draft text
  // survives, which is the documented default (see `validateAttachments`).
  useEffect(() => {
    const validate = validateAttachmentsRef.current;
    const composerId = conversationId ?? openingDraft?.storageId;
    if (!validate || !composerId) {
      attachmentsHydratedForRef.current = composerId;
      return undefined;
    }
    if (attachmentsHydratedForRef.current === composerId) return undefined;
    const restore = openingAttachmentRestore({ conversationId, openingDraft, attachments: attachmentsRef.current,
      pendingCount: openingUploadCount, onSavedBatch: onSavedOpeningBatch });
    if (restore === 'defer') return undefined;
    const source = restore === 'owned' ? null : readOpeningAttachmentSource(composerId, openingDraft?.storageId);
    if (!source) {
      attachmentsHydratedForRef.current = composerId;
      return undefined;
    }
    let cancelled = false;
    const attachmentsAtStart = attachmentsRef.current;
    void validateComposerAttachments(source.attachments, validate).then(valid => {
      if (cancelled) return;
      attachmentsHydratedForRef.current = composerId;
      // Only seeds an untouched composer: anything the operator staged while validation was in
      // flight is theirs and outranks a restore.
      if (attachmentsRef.current !== attachmentsAtStart) {
        setAttachments(staged => [...staged]);
        return;
      }
      if (valid.length === 0) {
        // Every reference was dead. Purge them so the next load does not pay for this again.
        writeCachedAttachments({ conversationId: source.id, attachments: [] });
        return;
      }
      restoreOpeningAttachmentBatch({ sourceId: source.id, composerId, openingDraft, onSavedOpeningBatch });
      setAttachments(staged => staged.length === 0 ? [...valid] : staged);
    });
    return () => {
      cancelled = true;
    };
  }, [conversationId, openingUploadCount, openingDraft?.storageId]);
}

async function validateComposerAttachments(cached: readonly ChatAttachment[], validate: NonNullable<UseComposerOptions['validateAttachments']>): Promise<readonly ChatAttachment[]> {
  try {
    return await validate(cached);
  } catch {
    // A validator that throws tells us nothing about the files, so assume none survived rather
    // than restoring references we cannot vouch for.
    return [];
  }
}

export function usePersistComposerAttachments({
  conversationId, attachments, validateAttachmentsRef, attachmentsHydratedForRef, openingDraft,
}: {
  conversationId: UseComposerOptions['conversationId'];
  attachments: ChatAttachment[];
  openingDraft: OpeningComposerDraft | undefined;
  validateAttachmentsRef: { current: UseComposerOptions['validateAttachments'] };
  attachmentsHydratedForRef: { current: string | null | undefined };
}): void {
  // Persists staged attachments once the restore for THIS conversation has settled. Gated on the
  // settle marker so a mount's initial empty `attachments` cannot delete what is still being
  // restored. An empty list deletes the entry, so a send (which clears attachments) also clears the
  // cached references, matching the draft text's own rule.
  useEffect(() => {
    const composerId = conversationId ?? openingDraft?.storageId;
    if (!validateAttachmentsRef.current || !composerId) return;
    if (attachmentsHydratedForRef.current !== composerId) return;
    if (!conversationId && openingDraft?.batchId) writeCachedAttachmentBatchId({ conversationId: composerId, batchId: openingDraft.batchId });
    writeOpeningAwareAttachments(composerId, openingDraft, attachments);
  }, [attachments, conversationId, openingDraft]);

}
