/**
 * Whether a message's words were typed by the person (`'composer'`) or put there by code
 * (`'programmatic'`). Hosts use this to decide whether words may change saved behaviour without
 * review, so every unknown reads as `'programmatic'`.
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
