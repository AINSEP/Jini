/** Reply-length preferences shared by host settings and native runners. */
export type ReplyLength = 'short' | 'normal' | 'detailed';

export const DEFAULT_REPLY_LENGTH: ReplyLength = 'short';

export const REPLY_LENGTH_OPTIONS: readonly { value: ReplyLength; label: string }[] = [
  { value: 'short', label: 'Short' },
  { value: 'normal', label: 'Normal' },
  { value: 'detailed', label: 'Detailed' },
];

/** Resolve the guidance that a host or runner adds to its system instructions. */
export function replyLengthGuidance({ replyLength = DEFAULT_REPLY_LENGTH }: { readonly replyLength?: ReplyLength } = {}): string {
  switch (replyLength) {
    case 'normal': return 'Use a balanced reply length.';
    case 'detailed': return 'Give a detailed reply.';
    default: return 'Keep replies short and direct.';
  }
}
