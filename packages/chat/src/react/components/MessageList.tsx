/**
 * @module MessageList
 *
 * Renders a conversation's messages via `<MessageRow>`, and — matching
 * `useConversation`'s `scrollIntent` flag (see
 * `ADS-memory/reports/jini-port/recon/r4b-webui-design.md` §4: "message array, optimistic
 * user message, scroll-intent flag") — auto-scrolls to the newest content
 * whenever `scrollIntent` is true, calling `onScrolled` once it has. The
 * scroll-anchoring state lives in `useMessageListAutoScroll`
 * (`MessageList.hooks.ts`); see that file for why it is presentational.
 */
import { memo, useMemo } from 'react';
import { projectAcceptedInputMessages } from '../../core/accepted-input.js';
import type { ChatMessage } from '../../core/index.js';
import { isTerminalRunStatus } from '../../core/index.js';
import type { ChatUsageSummary } from '../../core/turn-usage.js';
import { useT } from '../hooks/context.js';
import { useMessageListAutoScroll, useConversationUsage } from './MessageList.hooks.js';
import { ContinueNotices } from './ContinueNotices.js';
import { MessageRow, type MessageRowProps } from './MessageRow.js';
import { QueuedUserMessage, type PendingPrompt, type QueuedUserMessageProps } from './QueuedUserMessage.js';

export interface MessageListProps extends Pick<MessageRowProps, 'projectFileNames' | 'onRequestOpenFile' | 'onRetryToolCall' | 'renderAttachment' | 'renderMessageActions' | 'onFork' | 'showUsageTotal' | 'showUsageLine' | 'toolCallDisplay' | 'showThinking' | 'sendingLabel'>, Pick<QueuedUserMessageProps, 'useTHook' | 'useAttachmentGalleryHook'> {
  messages: ChatMessage[];
  /** Keys the dismissal of the long-chat notice for this browser session. */
  conversationId?: string | null | undefined;
  isStreaming?: boolean;
  /** Mirrors `useConversation().scrollIntent` — when `true`, this component scrolls to the bottom on mount/update. */
  scrollIntent?: boolean;
  /** Called once the auto-scroll has run, mirroring `useConversation().acknowledgeScroll`. */
  onScrolled?: () => void;
  activeQuestionFormMessageId?: string | null;
  questionFormSubmittedAnswersByMessageId?: Record<string, Record<string, string | string[]>>;
  onQuestionFormSubmit?: (messageId: string, text: string, answers: Record<string, string | string[]>) => void;
  /** A pending card may be keyed by the user message before the assistant message exists. */
  approvalCardsByMessageId?: Readonly<Record<string, NonNullable<MessageRowProps['approvalCards']>>>;
  /** Host text shown under the named messages, keyed by message id. Remove a key to clear it. */
  messageNotices?: Readonly<Record<string, string>> | undefined;
  /**
   * MOVE: Pending inputs render as the newest transcript entries, never persisted ChatMessages.
   * Their accepted ids identify cancellations; the singular prop remains a host compatibility seam.
   */
  pendingPrompt?: PendingPrompt | null;
  pendingPrompts?: readonly PendingPrompt[];
  /** Sends "Continue" after a run stopped at its tool-step budget. Absent: no Continue button. */
  onContinueRun?: (() => void) | undefined;
}

type TranscriptRowProps = Omit<MessageListProps, 'messages' | 'isStreaming' | 'scrollIntent' | 'onScrolled'
  | 'pendingPrompt' | 'pendingPrompts' | 'onContinueRun' | 'useTHook' | 'useAttachmentGalleryHook'>;

function questionFormProps({ messageId, submittedAnswers, onSubmit }: {
  messageId: string;
  submittedAnswers: Record<string, string | string[]> | undefined;
  onSubmit: MessageListProps['onQuestionFormSubmit'];
}) {
  return {
    ...(submittedAnswers !== undefined ? { questionFormSubmittedAnswers: submittedAnswers } : {}),
    ...(onSubmit !== undefined ? { onQuestionFormSubmit: (text: string, answers: Record<string, string | string[]>) => onSubmit(messageId, text, answers) } : {}),
  };
}

function renderMessageRow(
  { message, isLast, isStreaming, usageSummary, sending, showAccessNotice }: {
    message: ChatMessage;
    isLast: boolean;
    sending: boolean;
    showAccessNotice: boolean;
    isStreaming: boolean;
    usageSummary: ChatUsageSummary | undefined;
  },
  { activeQuestionFormMessageId, questionFormSubmittedAnswersByMessageId, onQuestionFormSubmit, approvalCardsByMessageId, conversationId, messageNotices, ...rowProps }: TranscriptRowProps = {},
) {
  const runStreaming = isLast && isStreaming && !isTerminalRunStatus({ status: message.runStatus });
  const approvalCards = cardsForMessage(approvalCardsByMessageId, message.id);
  return (
    <MessageRow
      key={message.id}
      message={message}
      // MessageRow owns the display defaults; forward host overrides without duplicating them here.
      {...rowProps}
      {...(approvalCards ? { approvalCards, approvalConversationId: conversationId } : {})}
      notice={messageNotices?.[message.id]}
      showAccessNotice={showAccessNotice}
      {...(usageSummary === undefined ? {} : { usageSummary })}
      runStreaming={runStreaming}
      runSending={sending}
      runSucceeded={message.runStatus === 'succeeded'}
      questionFormInteractive={message.id === activeQuestionFormMessageId}
      // Only the answerable row takes a handler: the per-row wrapper is new on every render and would
      // re-render every memoized row while a reply streams. A locked form ignores it anyway.
      {...questionFormProps({ messageId: message.id, submittedAnswers: questionFormSubmittedAnswersByMessageId?.[message.id],
        onSubmit: message.id === activeQuestionFormMessageId ? onQuestionFormSubmit : undefined })}
    />
  );
}

type Card = NonNullable<MessageRowProps['approvalCards']>[number];

function cardsForMessage(cards: MessageListProps['approvalCardsByMessageId'], id: string) {
  return cards && Object.hasOwn(cards, id) ? cards[id] : undefined;
}

/** Use the host's message binding in this transcript and prefer the copy that can still be answered. */
function approvalCardsForTranscript({ messages, cardsByMessageId }: {
  messages: ChatMessage[];
  cardsByMessageId: MessageListProps['approvalCardsByMessageId'];
}): MessageListProps['approvalCardsByMessageId'] {
  if (!cardsByMessageId) return undefined;
  const cards = new Map<string, { messageId: string; card: Card }>();
  for (const { id } of messages) {
    for (const card of cardsForMessage(cardsByMessageId, id) ?? []) {
      if (preferApprovalCard(card, cards.get(card.card.id)?.card)) {
        cards.set(card.card.id, { messageId: id, card });
      }
    }
  }
  return approvalsByRow(cards.values());
}

function approvalsByRow(cards: Iterable<{ messageId: string; card: Card }>) {
  const byMessage = new Map<string, Card[]>();
  for (const { messageId, card } of cards) {
    const row = byMessage.get(messageId);
    if (row) row.push(card);
    else byMessage.set(messageId, [card]);
  }
  return Object.fromEntries(byMessage);
}

function preferApprovalCard(card: Card, existing: Card | undefined): boolean {
  return !existing || (canAnswerCard(card) && !canAnswerCard(existing));
}

function canAnswerCard(card: Card): boolean {
  return Boolean(card.onAnswer && !card.expired);
}

function renderTranscriptMessages({ messages, isStreaming, usageByMessage, rowProps }: {
  messages: ChatMessage[]; isStreaming: boolean; usageByMessage: Map<string, ChatUsageSummary>; rowProps: TranscriptRowProps;
}, _options = {}) {
  const accessNoticeId = firstAccessNotice({ messages });
  const cards = approvalCardsForTranscript({ messages, cardsByMessageId: rowProps.approvalCardsByMessageId });
  const transcriptProps = cards === undefined ? rowProps : { ...rowProps, approvalCardsByMessageId: cards };
  return messages.map((message, index) => renderMessageRow({
    message,
    showAccessNotice: message.id === accessNoticeId,
    isLast: message.id === messages[messages.length - 1]?.id,
    // A reply's start is accepted together with its user turn. A run id also proves acceptance
    // after reload, when a legacy pending flag can survive.
    sending: message.runId === undefined && messages[index - 1]?.inputPending === true,
    isStreaming,
    usageSummary: usageByMessage.get(message.id),
  }, transcriptProps));
}

function firstAccessNotice({ messages }: { messages: ChatMessage[] }, _options = {}) {
  // Derive from saved events so replay/remount does not repeat the notice.
  return messages.find(message => message.role === 'assistant'
    && message.events?.some(event => event.kind === 'status' && event.label === 'full_cli_access' && event.detail))?.id;
}

/** Hooks MessageList calls; defaults to the real ones, a test hands in fakes. */
const defaultMessageListHooks = { useConversationUsage, useMessageListAutoScroll };
type MessageListHooks = typeof defaultMessageListHooks;

/**
 * Memoized: the pane re-renders on every composer keystroke, and re-rendering a long transcript
 * (hundreds of tool rows, MCP-UI cards, markdown) per key made typing lag (owner report
 * 2026-10-08). Callers must pass stable props — `ChatPane` memoizes `pendingPrompts` and
 * `projectFileNames` for exactly this.
 */
export const MessageList: import('react').NamedExoticComponent<MessageListProps & { hooks?: MessageListHooks | undefined }> = memo(function MessageList({
  messages: sourceMessages,
  conversationId,
  isStreaming = false,
  scrollIntent = false,
  onScrolled,
  pendingPrompt,
  pendingPrompts,
  onContinueRun,
  useTHook,
  useAttachmentGalleryHook,
  hooks = defaultMessageListHooks, ...rowProps
}: MessageListProps & { hooks?: MessageListHooks | undefined }) {
  const messages = useMemo(() => projectAcceptedInputMessages({ messages: sourceMessages }), [sourceMessages]);
  const usageByMessage = hooks.useConversationUsage({ messages });
  const { containerRef, onScroll, scrollInput, awayFromLatest, jumpToLatest, scrollable, jumpToTop } = hooks.useMessageListAutoScroll({ messages, scrollIntent }, onScrolled !== undefined ? { onScrolled } : {});

  return (
    <div
      className="jini-message-list"
      ref={containerRef}
      onScroll={onScroll}
      tabIndex={0}
      {...scrollInput}
      data-agent-element="chat-transcript"
      data-agent-role="list"
      data-agent-label="The conversation transcript, oldest message first"
    >
      {renderTranscriptMessages({ messages, isStreaming, usageByMessage, rowProps: { ...rowProps, conversationId } })}
      <ContinueNotices conversationId={conversationId} messages={messages} onContinueRun={onContinueRun} onFork={rowProps.onFork} />
      {(pendingPrompts ?? (pendingPrompt ? [pendingPrompt] : [])).map((prompt, index) => (
        <QueuedUserMessage key={prompt.id ?? index} prompt={prompt} renderAttachment={rowProps.renderAttachment}
          legacyReceipt={pendingPrompts === undefined && prompt.onSendNow === undefined}
          useTHook={useTHook} useAttachmentGalleryHook={useAttachmentGalleryHook} />
      ))}
      {awayFromLatest ? <JumpArrow direction="down" onJump={jumpToLatest} />
        : scrollable ? <JumpArrow direction="up" onJump={jumpToTop} /> : null}
    </div>
  );
});

/**
 * Sticky, zero-height last child of the scroll container, so the button floats at the list's
 * bottom-right just above the composer without a wrapper element changing the pane's flex layout.
 * Owner 2026-11-13: the centred "↓ Jump to latest" pill covered a message; it is an icon-only arrow
 * now — down to the latest when scrolled away, up to the top when already there. The label lives in
 * aria-label/title only, so screen readers and hover still name it.
 */
function JumpArrow({ direction, onJump, useTHook = useT }: { direction: 'up' | 'down'; onJump: () => void } & { useTHook?: typeof useT }) {
  const t = useTHook();
  const label = direction === 'down' ? t('Jump to latest') : t('Jump to top');
  return (
    <div className="jini-message-list__jump">
      <button type="button" className="jini-message-list__jump-btn" onClick={onJump} aria-label={label} title={label}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          {direction === 'down'
            ? <><path d="M12 5v14" /><path d="m19 12-7 7-7-7" /></>
            : <><path d="M12 19V5" /><path d="m5 12 7-7 7 7" /></>}
        </svg>
      </button>
    </div>
  );
}
