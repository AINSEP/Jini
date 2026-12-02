import type { ChatMessage } from '../../core/messages.js';

/** Local rollback data; a duplicate acknowledges delivery without creating a reply. */
export interface ConversationAttempt {
  assistantId: string;
  replaced: ChatMessage[];
  duplicate: boolean;
}

export function restoreDuplicateAttempt({ previous, attempt }: {
  previous: ChatMessage[]; attempt: ConversationAttempt;
}, _options = {}): ChatMessage[] {
  return previous.flatMap((message, index) => {
    if (message.id === attempt.assistantId) return attempt.replaced;
    if (message.inputPending && previous[index + 1]?.id === attempt.assistantId) return [{ ...message, inputPending: false }];
    return [message];
  });
}
