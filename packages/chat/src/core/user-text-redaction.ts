/** Chat's credential policy; the text and message steps live in core so every chat store runs them. */
import { redactUserMessage, redactUserText, type RedactUserText, type UserTextRedactionOptions } from '@jini-ai/core/chat-storage';
import type { ChatMessage } from './messages.js';
export {
  CREDENTIAL_CARD_GUIDANCE, redactUserMessage, redactUserText, SECRET_REDACTED_NOTICE,
  type RedactUserText, type SecretRedactionSignal, type UserTextRedaction, type UserTextRedactionOptions,
} from '@jini-ai/core/chat-storage';

/** Also protects replay of historical text accepted before the guard was installed. */
export function redactUserHistory({ history }: { readonly history: readonly ChatMessage[] }, options: UserTextRedactionOptions = {}): ChatMessage[] {
  return history.map(message => redactUserMessage({ message }, options).message);
}

/** Redact model input and append the host's non-secret card guidance once, using the redaction
 * signal rather than display text. `secretRedacted` carries an earlier ingress/composer signal;
 * persistence must continue to use redactUserText/redactUserMessage without the model note. */
export function guardUserText(
  { text }: { readonly text: string },
  options: { readonly modelNote?: string; readonly secretRedacted?: boolean; readonly redactUserText?: RedactUserText } = {},
): string {
  const safe = (options.redactUserText ?? redactUserText)({ text }, {});
  if (!safe.secretRedacted && options.secretRedacted !== true) return safe.text;
  if (!options.modelNote || safe.text.includes(options.modelNote)) return safe.text;
  return `${safe.text}\n\n${options.modelNote}`;
}
