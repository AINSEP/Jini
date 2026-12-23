/**
 * Whether a message was sent from the input box (`'composer'`) or written by code (`'programmatic'`).
 * `'composer'` does not mean every word was typed: the text may include what the person pasted, dropped
 * or restored. A host that must know what was typed, such as before words change saved behaviour without
 * review, reads {@link ChatInputProvenance}. Every unknown reads as `'programmatic'`.
 */
export type ChatMessageOrigin = 'composer' | 'programmatic';

/**
 * The origin of text made from several parts, or of one stored record: `'composer'` only when there
 * is at least one part and every part says so. A missing origin (an older record) is not.
 * @complexity Time O(n) in the parts; space O(1).
 */
export function joinMessageOrigins({ origins }: { origins: readonly (ChatMessageOrigin | undefined)[] }, _options = {}): ChatMessageOrigin {
  return origins.length > 0 && origins.every(origin => origin === 'composer') ? 'composer' : 'programmatic';
}

/** The draft's origin after a write. Emptying the composer is the only thing that clears code's mark. */
export function draftOriginAfterWrite({ next, written }: { next: string; written: ChatMessageOrigin }, _options = {}): ChatMessageOrigin {
  return next === '' ? 'composer' : written;
}

/**
 * Positive signals only. Older input and unknown sources make neither claim.
 * `leadingCommandTyped`: the person typed every character of the leading `/command`; pasted or dropped
 * commands do not count. `allTextOwn`: no part of the text was pasted or dropped (typing and the
 * person's dictation count).
 */
export interface ChatInputProvenance {
  leadingCommandTyped?: boolean;
  allTextOwn?: boolean;
}

/** A batch starts with its first nonblank input. Every nonblank input must vouch for its text. */
export function joinInputProvenance({ inputs }: {
  inputs: readonly (ChatInputProvenance & { text: string })[];
}): ChatInputProvenance {
  const parts = inputs.filter(input => input.text.trim());
  return {
    leadingCommandTyped: parts[0]?.leadingCommandTyped === true,
    allTextOwn: parts.length > 0 && parts.every(input => input.allTextOwn === true),
  };
}
