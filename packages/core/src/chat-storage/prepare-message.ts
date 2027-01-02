import type { AgentEvent } from '../contracts/site/chat-core.js';
import { redactReplyForStorage, type AssistantReplyRedactionOptions } from './assistant-reply-redaction.js';
import { persistedEvents } from './persisted-events.js';
import { redactUserMessage, type SecretRedactionSignal, type UserTextRedactionOptions } from './user-text-redaction.js';

/**
 * @file The one preparation step between a chat message and any store. A store calls it on the
 * complete message (never on one streamed piece: a value can be split across pieces), writes the
 * result, and then reports `signal` once the write succeeded.
 */

/** Both text policies. Without `redactAssistantReply`, replies are stored as written. */
export type MessagePreparationOptions = UserTextRedactionOptions & AssistantReplyRedactionOptions;

/** The fields the step reads. Every other field belongs to the store's own message shape. */
type PreparableMessage = { readonly role: string; readonly content: string; readonly events?: unknown };

export interface PreparedMessage<Message> {
  readonly message: Message;
  /** Set when user text was masked. Report it through {@link reportPreparedMessage} after saving. */
  readonly signal?: SecretRedactionSignal;
}

const isEvent = (value: unknown): value is AgentEvent =>
  value !== null && typeof value === 'object' && typeof (value as { kind?: unknown }).kind === 'string';

/** A message's agent events, or undefined when it has none or the host keeps something else there. */
function agentEventsOf(message: PreparableMessage): readonly AgentEvent[] | undefined {
  return Array.isArray(message.events) && message.events.every(isEvent) ? message.events : undefined;
}

/** Apply the text policies to a complete message. Stores that encode events themselves start here. */
export function prepareMessageText<Message extends PreparableMessage>(
  { message }: { readonly message: Message }, options: MessagePreparationOptions = {},
): PreparedMessage<Message> {
  if (message.role === 'assistant' && options.redactAssistantReply) {
    const events = agentEventsOf(message);
    const safe = redactReplyForStorage({ content: message.content, events: events ?? [] }, options);
    return { message: { ...message, content: safe.content, ...(events === undefined ? {} : { events: [...safe.events] }) } };
  }
  const { redactUserText } = options;
  const result = redactUserMessage({ message }, redactUserText ? { redactUserText } : {});
  if (!result.secretRedacted) return { message: result.message.content === message.content ? message : { ...message, content: result.message.content } };
  return { message: { ...message, content: result.message.content }, signal: { secretRedacted: true, count: result.count } };
}

/**
 * {@link prepareMessageText}, then the persisted form of the events.
 * @complexity O(message bytes).
 */
export function prepareMessageForStorage<Message extends PreparableMessage>(
  { message }: { readonly message: Message }, options: MessagePreparationOptions = {},
): PreparedMessage<Message> {
  const prepared = prepareMessageText({ message }, options);
  const events = agentEventsOf(prepared.message);
  const stored = events && persistedEvents(events);
  return stored === events ? prepared : { ...prepared, message: { ...prepared.message, events: stored } };
}

/** Tell the host that user text was masked, without the text. Call only after the write succeeded. */
export function reportPreparedMessage({ signal }: { readonly signal?: SecretRedactionSignal }, options: MessagePreparationOptions = {}): void {
  if (signal) options.onSecretRedacted?.(signal);
}
