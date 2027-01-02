import { withPrivateCause } from '../redaction-error-chain.js';
import type { AgentEvent } from '../contracts/site/chat-core.js';

export interface AssistantReplyRedactionOptions {
  /** Optional storage policy, called on complete reply text or thinking collected for a write. */
  readonly redactAssistantReply?: (input: { readonly text: string }) => string;
}

type ReplyRedactor = NonNullable<AssistantReplyRedactionOptions['redactAssistantReply']>;
type ReplyEventKind = 'text' | 'thinking';

function redactText(text: string, redact: ReplyRedactor): string {
  if (text === '') return text;
  const failed = () => new Error('The assistant reply redactor failed.');
  let result: unknown;
  try { result = redact({ text }); } catch (cause) {
    // The original error can contain the text the host tried to redact.
    throw withPrivateCause({ error: failed(), cause });
  }
  if (typeof result !== 'string') throw failed();
  return result;
}

function redactEventText(events: readonly AgentEvent[], kind: ReplyEventKind, redact: ReplyRedactor): readonly AgentEvent[] {
  const original = events.flatMap(event => event.kind === kind ? [event.text] : []).join('');
  const text = redactText(original, redact);
  if (text === original) return events;
  // A string redactor cannot map changed offsets to event boundaries. Put the safe text in
  // the first event of this kind and keep all tool, card and status events in order.
  let replaced = false;
  return events.flatMap(event => {
    if (event.kind !== kind) return [event];
    if (replaced) return [];
    replaced = true;
    return [{ kind, text }];
  });
}

export function redactReplyForStorage(
  { content, events }: { content: string; events: readonly AgentEvent[] },
  { redactAssistantReply }: AssistantReplyRedactionOptions = {},
): { content: string; events: readonly AgentEvent[] } {
  if (!redactAssistantReply) return { content, events };
  return {
    content: redactText(content, redactAssistantReply),
    events: redactEventText(redactEventText(events, 'text', redactAssistantReply), 'thinking', redactAssistantReply),
  };
}
