import { fromThrown } from '@jini-ai/core/redaction';
import type { ChatAttachment } from '../../core/messages.js';
import type { ChatMessageOrigin } from '../../core/message-origin.js';
import { readCachedDraft, readCachedDraftOrigin, readCachedDraftProvenance, readCachedFolders } from './composer-draft-cache.js';
import type { UseAssistantChats } from './assistant-chats-contracts.js';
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

type OpeningLoad = { seq: number; detail?: string; retry?: () => void };

export function openingView({ activeId, paneKey, keepPaneOnRestore, selection }: {
  activeId: string | null; paneKey: string; keepPaneOnRestore: boolean; selection: { openingDraft: OpeningComposerDraft; boundOpeningId: string | null; load: OpeningLoad | null };
}): Pick<UseAssistantChats, 'hydrateInitialMessages' | 'openingDraft' | 'conversationLoading' | 'loadFailure'> {
  const { openingDraft, boundOpeningId } = selection;
  const inPlace = keepPaneOnRestore && paneKey === "new";
  const bound = activeId !== null && activeId === boundOpeningId;
  return {
    ...(inPlace && activeId !== null ? { hydrateInitialMessages: true } : {}),
    ...(inPlace || bound ? { openingDraft } : {}),
    ...openingLoadView(selection.load),
  };
}


function openingLoadView(load: OpeningLoad | null): Pick<UseAssistantChats, 'conversationLoading' | 'loadFailure'> {
  if (!load) return {};
  const { detail, retry } = load;
  return { conversationLoading: true, ...(retry && detail !== undefined ? { loadFailure: { detail, retry } } : {}) };
}
