import { projectAcceptedInputMessages } from './accepted-input.js';
import { MAX_CONVERSATION_TITLE_LENGTH } from './conversation-title.js';
import type { ChatMessage } from './messages.js';
import { redactUserText } from './user-text-redaction.js';

export type ForkSummaryPort = (input: { excerpts: readonly { role: ChatMessage['role']; text: string }[]; signal: AbortSignal }) => Promise<string>;

export class ForkMessageError extends Error {
  constructor(message: string, readonly code: 'FORK_SOURCE_MISSING' | 'FORK_SOURCE_EMPTY' | 'FORK_CREATE_FAILED') {
    super(message);
  }
}

/** Project queued user inputs before stopping at the selected visible message. */
export function planMessageFork({ messages, messageId }: { messages: readonly ChatMessage[]; messageId: string }) {
  const transcript = projectAcceptedInputMessages({ messages });
  const end = transcript.findIndex(message => message.id === messageId);
  // A stale click must never select a prefix of the currently open, unrelated chat.
  if (end < 0) throw new ForkMessageError('The selected message is no longer available. Choose a message and try again.', 'FORK_SOURCE_MISSING');
  const excerpts = transcript.slice(0, end + 1).map(({ role, content }) => ({
    role, text: redactUserText({ text: content }).text.replace(/\s+/gu, ' ').trim(),
  })).filter(({ text }) => text.length > 0);
  if (!excerpts.length) throw new ForkMessageError('The selected conversation has no text to carry over. Send a message first.', 'FORK_SOURCE_EMPTY');
  const opening = excerpts.find(({ role }) => role === 'user')?.text;
  const title = opening ? truncateTitle(`Continue: ${opening}`) : 'Continued chat';
  const summary = excerpts.map(({ role, text }) => `${role === 'user' ? 'You' : 'Assistant'}: ${text}`).join('\n');
  return { title, summary, excerpts };
}

function truncateTitle(title: string) {
  return Array.from(title).slice(0, MAX_CONVERSATION_TITLE_LENGTH).join('');
}

/** A fork seed is durable context and does not represent a completed agent turn. */
export function isForkSeed(message: ChatMessage): boolean {
  return message.role === 'assistant' && message.id.startsWith('fork-')
    && message.content.startsWith('Earlier conversation excerpts for context only.\n');
}

/** Quote the seed so the earlier transcript cannot activate live markup. */
export function buildForkSeed({ summary, conversationId }: { summary: string; conversationId: string }): ChatMessage {
  const quoted = summary.replaceAll('`', 'ʼ').replaceAll('<', '‹');
  return {
    id: `fork-${conversationId}`,
    role: 'assistant',
    createdAt: Date.now(),
    content: ['Earlier conversation excerpts for context only.', '', '```', quoted, '```'].join('\n'),
  };
}
