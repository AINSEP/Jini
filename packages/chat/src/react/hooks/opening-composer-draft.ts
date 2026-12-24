import { fromThrown } from '@jini-ai/core/redaction';
import type { ChatAttachment } from '../../core/messages.js';
import type { ChatMessageOrigin } from '../../core/message-origin.js';
import { readCachedDraft, readCachedDraftOrigin, readCachedDraftProvenance, readCachedFolders } from './composer-draft-cache.js';
import type { LastConversationStore } from './last-conversation-store.js';

/** Owned by the chat controller so changing the pane key does not discard its unsent opening draft. */
export interface OpeningComposerDraft {
  readonly id: string;
  readonly storageId?: string;
  text?: { draft: string; origin: ChatMessageOrigin; typed: string };
  folders?: string[];
  attachments?: ChatAttachment[];
  batchId?: string;
  boundConversationId?: string;
}

/** Use the existing bounded draft caches with a reserved identity for an unopened conversation. */
export function restoreOpeningDraft(id: string, store: LastConversationStore | undefined): OpeningComposerDraft {
  const scope = store?.openingDraftScope;
  const target = scope === undefined ? null : store?.read();
  if (!target) return { id };
  const storageId = '\u0000opening-draft:' + JSON.stringify([scope, target]);
  const conversation = { conversationId: storageId };
  const draft = readCachedDraft(conversation);
  const folders = readCachedFolders(conversation);
  return { id, storageId, ...(folders.length > 0 ? { folders } : {}),
    ...(draft === null ? {} : { text: { draft, origin: readCachedDraftOrigin(conversation), typed: readCachedDraftProvenance(conversation) } }) };
}

/** Show the typed refusal without process diagnostics, stack frames, or filesystem locations. */
export function describeOpeningLoadFailure(error: unknown): string {
  const { code, vendorMessage } = fromThrown({ error }, { code: 'CONVERSATION_LOAD_FAILED' });
  const message = vendorMessage?.split(/\r?\n[ \t]+at /, 1)[0] ?? '';
  const redactPaths = (text: string) => text
    .replace(/(['"])(?:[a-z]:[\\/]|\/)[^'"\r\n]*\1/gi, '$1[redacted]$1')
    .replace(/(^|[\s(=])(?:[a-z]:[\\/]|\/)[^\s'"<>),;]+/gi, '$1[redacted]');
  return [redactPaths(message), redactPaths(code)].filter(Boolean).join(' · ');
}

export function preserveOpeningComposer({ opening, keepDraftOnInitialRestore, edited, restored, draft }: {
  opening: boolean; keepDraftOnInitialRestore: boolean | undefined; edited: boolean; restored: string | null; draft: string;
}) {
  if (!opening) return { keepDraft: false, keepAttachments: false };
  if (keepDraftOnInitialRestore) return { keepDraft: edited, keepAttachments: true };
  const keepDraft = restored === null && draft.trim() !== '';
  return { keepDraft, keepAttachments: keepDraft };
}
