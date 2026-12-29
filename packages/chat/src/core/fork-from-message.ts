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

/** Bounds of the text a fork carries over, in UTF-16 units. An omitted bound is unlimited. */
export interface ForkLimits {
  /** The most recent messages up to the selected one. The first user message is kept as the opening. */
  maxMessages?: number;
  /** Cut from each message before redaction, so a large paste is not scanned whole. */
  maxMessageChars?: number;
  /** Shared evenly between the carried messages. */
  maxSummaryChars?: number;
  /** The opening request, repeated only when `maxMessages` left it out. */
  maxIntentChars?: number;
}

type Excerpt = { role: ChatMessage['role']; text: string };

function clip(text: string, limit: number): string {
  if (text.length <= limit) return text;
  // Never leave half of a surrogate pair before the ellipsis.
  return text.slice(0, Math.max(0, limit - 1)).replace(/[\uD800-\uDBFF]$/, '') + '…';
}

function excerptOf({ role, content }: ChatMessage, maxChars: number): Excerpt {
  return { role, text: redactUserText({ text: clip(content, maxChars) }).text.replace(/\s+/gu, ' ').trim() };
}

const speaker = ({ role, text }: Excerpt) => `${role === 'user' ? 'You' : 'Assistant'}: ${text}`;

function summaryOf({ opening, excerpts, maxSummaryChars = Infinity }: { opening: string; excerpts: readonly Excerpt[]; maxSummaryChars?: number | undefined }): string {
  const intro = opening ? [`Started with: ${opening}`] : [];
  // Share the budget so a long paste cannot crowd out the chosen message.
  const perLine = Math.floor((maxSummaryChars - (intro[0]?.length ?? 0) - excerpts.length) / Math.max(1, excerpts.length));
  return [...intro, ...excerpts.map(entry => clip(speaker(entry), perLine))].join('\n');
}

/** The rows up to the selected one, bounded to a tail, as redacted excerpts plus the opening request. */
function carried(rows: readonly ChatMessage[], limits: ForkLimits = {}) {
  const { maxMessages = Infinity, maxMessageChars = Infinity, maxIntentChars = Infinity } = limits;
  const tail = rows.slice(Math.max(0, rows.length - maxMessages));
  const excerpts = tail.map(row => excerptOf(row, maxMessageChars)).filter(({ text }) => text.length > 0);
  const first = rows.find(({ role }) => role === 'user');
  const opening = first && !tail.includes(first) ? clip(excerptOf(first, maxMessageChars).text, maxIntentChars) : '';
  return { excerpts, opening, intent: opening || excerpts.find(({ role }) => role === 'user')?.text };
}

/**
 * Project queued user inputs before stopping at the selected visible message.
 *
 * By default the whole transcript is projected. `boundedScan` stops at the selected message and never
 * reads a later one, for hosts whose message text loads on access. Up to that point, `content` is read
 * only from the carried messages, the opening request and user rows that have events.
 */
export function planMessageFork(
  { messages, messageId }: { messages: readonly ChatMessage[]; messageId: string },
  { limits, boundedScan = false }: { limits?: ForkLimits | undefined; boundedScan?: boolean | undefined } = {},
) {
  const transcript = projectAcceptedInputMessages({ messages }, { throughId: boundedScan ? messageId : undefined });
  const end = transcript.findIndex(message => message.id === messageId);
  // A stale click must never select a prefix of the currently open, unrelated chat.
  if (end < 0) throw new ForkMessageError('The selected message is no longer available. Choose a message and try again.', 'FORK_SOURCE_MISSING');
  const { excerpts, opening, intent } = carried(transcript.slice(0, end + 1), limits);
  if (!excerpts.length && !intent) throw new ForkMessageError('The selected conversation has no text to carry over. Send a message first.', 'FORK_SOURCE_EMPTY');
  const title = titleOf(intent, limits !== undefined);
  const summary = summaryOf({ opening, excerpts, maxSummaryChars: limits?.maxSummaryChars });
  return { title, summary, excerpts };
}

/** A bounded fork marks a cut title; without limits it is cut silently, by code point. */
function titleOf(intent: string | undefined, marked: boolean) {
  if (!intent) return 'Continued chat';
  const title = `Continue: ${intent}`;
  if (marked) return clip(title, MAX_CONVERSATION_TITLE_LENGTH);
  return Array.from(title).slice(0, MAX_CONVERSATION_TITLE_LENGTH).join('');
}

/** A fork seed is durable context and does not represent a completed agent turn. */
export function isForkSeed(message: ChatMessage): boolean {
  return message.role === 'assistant' && message.id.startsWith('fork-')
    && /^(?:\[Open earlier chat\]\(.*\)\n\n)?Earlier conversation excerpts for context only\.\n/.test(message.content);
}

/** Quote the seed so the earlier transcript cannot activate live markup. With `sourceHref`, a link
 * to the source chat leads the seed. Pass only a link the host built itself. */
export function buildForkSeed(
  { summary, conversationId }: { summary: string; conversationId: string }, { sourceHref }: { sourceHref?: string | undefined } = {},
): ChatMessage {
  const quoted = summary.replaceAll('`', 'ʼ').replaceAll('<', '‹');
  return {
    id: `fork-${conversationId}`,
    role: 'assistant',
    createdAt: Date.now(),
    content: [...(sourceHref ? [`[Open earlier chat](${sourceHref})`, ''] : []),
      'Earlier conversation excerpts for context only.', '', '```', quoted, '```'].join('\n'),
  };
}
