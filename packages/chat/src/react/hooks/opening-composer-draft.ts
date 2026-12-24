import type { ChatAttachment } from '../../core/messages.js';
import type { ChatMessageOrigin } from '../../core/message-origin.js';

/** Owned by the chat controller so changing the pane key does not discard its unsent opening draft. */
export interface OpeningComposerDraft {
  readonly id: string;
  text?: { draft: string; origin: ChatMessageOrigin; typed: string };
  folders?: string[];
  attachments?: ChatAttachment[];
  batchId?: string;
  boundConversationId?: string;
}
