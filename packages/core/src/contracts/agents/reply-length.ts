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
    case 'normal': return 'Use a balanced reply length. Include the context needed to answer the question without unnecessary detail.';
    case 'detailed': return 'Give a detailed reply. Provide a full explanation with relevant reasoning, context, and examples.';
    default: return 'Keep replies short and direct. Answer in a few sentences, expand only when asked, and end with one clear next step.';
  }
}
