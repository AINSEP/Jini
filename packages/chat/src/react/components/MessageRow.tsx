import { FileRunContext } from './run-file-links.js';
import type { Logger } from '@jini-ai/core/primitives';
import { FolderChips } from './FolderChips.js';
import { TerminalNotice } from './TerminalNotice.js';
import { RunTimingDetails } from './RunTimingDetails.js';
import { projectAcceptedInputEvents } from '../../core/accepted-input.js';
import { MID_RUN_USER_MESSAGE_EXT_EVENT_NAME } from './MidRunUserMessage.js';
import { useSurfaceAnswerContexts } from './mcp-ui-question-input.js';
import { terminalMessageNotice, continuingRunNotice } from '../../core/durable-projection.js';
import type { ChatUsageSummary } from '../../core/turn-usage.js';
import { messageTimeTitle, toolErrorEndLabel, usageEndLabel, usageLayout, useMessageUsage, useUsageSummary } from './MessageRow.usage.js';
/**
 * @module MessageRow
 *
 * Renders one `ChatMessage` — a dumb, props-in/JSX-out composition of this
 * package's own leaves (`<Markdown>`, `<ToolCard>` via `useToolTimeline`,
 * `<QuestionForm>` via `splitOnQuestionForms`). Unlike `ToolCard`/
 * `QuestionForm`/`TodoCard`/`NextStepActions`, this component is NOT a
 * direct port of an OD file: the two source branches this package was built
 * from (`refactor/web-chat-pane-slice`, `refactor/web-chat-composer-slice-pr`)
 * decompose `ChatPane.tsx`/`ChatComposer.tsx`, not `AssistantMessage.tsx`
 * (3,317 lines) — that god-component's own vertical-slice extraction is a
 * separate, not-yet-dispatched task (see
 * `ADS-memory/reports/jini-port/recon/r4b-webui-design.md` §3's suggested "AssistantMessage
 * first" ordering, which this task's sources don't cover). This is
 * therefore a fresh, reasonable v1 composition of the already-ported leaves,
 * not a byte-for-byte port — text and question-forms interleave in original
 * order (via `splitOnQuestionForms`).
 *
 * Tool cards now interleave too (`../message-blocks.js`), which they did not in
 * v1. That original deferral fused the text on either side of a tool call into
 * one run — a message read as `"I'll look for a tool that changes the
 * language.Done — the language is now English."`, two thoughts from before and
 * after the call joined mid-sentence, with every card pooled at the bottom.
 * `AssistantMessage.tsx`'s richer derivations (`deriveFileOps`/
 * `stripTodoToolGroups`/etc.) remain a TODO for that god-component's own
 * extraction task; plain ordering did not need to wait for them.
 *
 * `interleaveMessageBlocks` returns `null` when it cannot prove the
 * reconstruction is lossless, and this component then renders exactly the flat
 * layout it always did. Both paths are live, so the fallback is not dead code —
 * see that module's header for the conditions.
 *
 * Both message roles also carry a per-message copy affordance
 * (`CopyMessageButton`), rendered inside a `.jini-message-actions` row.
 * Assistant rows render that row as an extension seam: `branch`/thumbs-up/
 * thumbs-down are meant to join `copy` there later, as siblings in the same
 * row, once their backends (conversation branching, feedback storage) exist
 * — see the seam comment at that row's call site. Copy always copies the raw
 * markdown *source* — `message.content` (user) or `visibleContent`
 * (assistant, post `stripArtifact`) — never a flattened read of the rendered
 * DOM, so a table, fence, or `**bold**` marker survives the round trip.
 *
 * The assistant action row is further withheld while `message.runStatus`
 * has not yet reached a terminal state (`isRunInProgress` below) — not just
 * while there is literally nothing to show (`isPendingWithNoContent`).
 * Text and tool rows can settle onto the screen before the run itself ends
 * (e.g. a trailing tool call still in flight), and the copy affordance must
 * not appear until the whole message is done, not merely until its current
 * chunk stopped arriving.
 */
import React, { memo, useMemo, type ReactNode } from 'react';
import type { ChatAttachment, ChatMessage, ChatRunStatus, IsAnsweredCard } from '../../core/index.js';
import { assistantContentFromEvents, isAwaitingAnswer, isTerminalRunStatus, stripArtifact } from '../../core/index.js';
import { useToolTimeline, type ToolTimelineRow } from '../hooks/useToolTimeline.js';
import { useExtEventGroups, type ExtEventGroup } from '../hooks/useExtEventGroups.js';
import { useRunActivity } from '../hooks/useRunActivity.js';
import { useAnsweredCards } from '../hooks/useAnsweredCards.js';
import { interleaveMessageBlocks, splitMidRunBlocks, type MessageBlock } from '../message-blocks.js';
import { RunTiming } from './RunTiming.js';
import { useT, useI18n, useExtEventRendererRegistry } from '../hooks/context.js';
import type { ExtEventRendererRegistry } from '../ext-event-renderer-registry.js';
import { AttachmentPreviewModal } from './AttachmentPreviewModal.js';
import { SentAttachmentButton } from './SentAttachment.js';
import { useAttachmentGallery } from './AttachmentGallery.hooks.js';
import { CopyMessageButton } from './CopyMessageButton.js';
import { ForkMessageButton, type ForkMessageHandler } from './ForkMessageButton.js';
import { applyToolCallDisplay, toolRowsForDisplay, type ToolCallDisplay } from '../tool-call-display.js';
import { useAssistantMessageRenderers } from './MessageRow.hooks.js';
import { ApprovalCard, canAnswerCard, type ApprovalCardProps } from './ApprovalCard.js';
import type { AgentEvent } from "@jini-ai/core/contracts/site/chat-core";

export interface MessageRowProps {
  report?: Pick<Logger, 'error'> | undefined;
  message: ChatMessage;
  /** Conversation hosts show the first access status only; standalone rows retain it by default. */
  showAccessNotice?: boolean;
  /** Per-turn charge and prefix total derived from the complete conversation's persisted events. */
  usageSummary?: ChatUsageSummary;
  /** Append the chat's running total as of each reply ("· total $3.95") to its Done line. On by default
   * (owner, 2026-10-10: keep the total); pass `false` to show only each turn's own cost. */
  showUsageTotal?: boolean;
  /** Show the "Done · time · cost" line(s) at all. On by default; `false` hides every one, total
   * included (a host's "Done line" display choice, 2026-10-11). */
  showUsageLine?: boolean;
  /** How tool calls show (`../tool-call-display.ts`): every card (`'show'`, the default), one
   * fold-up line per turn (`'collapsed'`), or compact unrecovered failures (`'hidden'`). */
  toolCallDisplay?: ToolCallDisplay;
  /** Show the model's reasoning (`thinking` events) as a fold-up block where it happened. Off by
   * default — the transcript never showed it before this option. Needs the interleaved layout; a
   * message that falls back to the flat layout shows none. */
  showThinking?: boolean;
  /** Whether this message's own run is still streaming. */
  runStreaming?: boolean;
  /** Whether the server has yet to accept this reply's run (its user turn is still pending). */
  runSending?: boolean;
  /** Host-localized text shown verbatim only while this run is active and sending.
   * Omit to use the translated `Sending…` label. */
  sendingLabel?: string;
  runSucceeded?: boolean;
  /** Whether this message's question-form (if any) is still the active/answerable one. */
  questionFormInteractive?: boolean;
  questionFormSubmittedAnswers?: Record<string, string | string[]>;
  onQuestionFormSubmit?: (text: string, answers: Record<string, string | string[]>) => void;
  /** Live cards belong to the host, not persisted message text or tool results. */
  approvalCards?: readonly ApprovalCardProps[];
  approvalConversationId?: string | null | undefined;
  projectFileNames?: Set<string>;
  onRequestOpenFile?: (name: string) => void;
  /** The person asked to retry a failed tool call. Omit for no retry button. */
  onRetryToolCall?: ((input: { messageId: string; toolUseId: string; toolName: string }) => void) | undefined;
  /** Host-supplied renderer for a `ChatAttachment` chip. Falls back to a plain filename chip. */
  renderAttachment?: (attachment: ChatAttachment) => ReactNode;
  renderMessageActions?: ((message: ChatMessage) => ReactNode) | undefined;
  /** A short host notice for this message; shown on user messages. */
  notice?: string | undefined;
  /** Shows a fork button beside Copy; omit it and no button renders. Bound to the conversation by
   * the caller (`ChatPane`'s `onForkFromMessage` adds the session id). */
  onFork?: ForkMessageHandler | undefined;
}

/**
 * True while an assistant message is still fully pending — no visible text
 * and no tool rows have arrived yet. Shared by the "Thinking…" placeholder
 * and the action row's own visibility below, since the two are mutually
 * exclusive by construction: a message with nothing to show yet has nothing
 * worth a copy/branch/feedback row either. Pulled out of `MessageRow` itself
 * (rather than inlined at each call site, as it was before this row existed)
 * so the condition is asserted once instead of duplicated.
 * @param message - The message being rendered.
 * @param visibleContent - `message.content` with any `<artifact>` block stripped.
 * @param toolRowCount - `useToolTimeline(...).rows.length` for this message.
 * @complexity O(1) — three comparisons, no loops or recursion.
 */
function isPendingWithNoContent(message: ChatMessage, visibleContent: string, toolRowCount: number): boolean {
  return message.runStatus === 'running' && !visibleContent.trim() && toolRowCount === 0;
}

/**
 * True while an assistant message's own run has been handed a lifecycle status but has not yet
 * reached a terminal one (`succeeded` | `failed` | `canceled`) — this covers `running` and also
 * `queued`, the brief window before streaming starts. A message whose `runStatus` is `undefined`
 * (no live run ever attached — e.g. history loaded from storage) is never "in progress": only a
 * message actively wired to a lifecycle status can be mid-run, so those messages fall through to
 * "done" rather than being treated as perpetually running.
 *
 * This is deliberately broader than `isPendingWithNoContent` above: that predicate answers "is
 * there nothing to show yet" (content OR a tool row already arriving flips it to false), while
 * this one answers "has the run itself finished" — the actual reported bug was text/tool rows
 * already on screen while a trailing tool call was still in flight, i.e. not-pending but also
 * not-done. The two are combined at the copy-button call site rather than merged into one
 * predicate, since `isPendingWithNoContent` still owns the separate "Thinking…" placeholder.
 * @param runStatus - `message.runStatus` from the message being rendered.
 * @complexity O(1) — one comparison plus a set lookup via `isTerminalRunStatus`.
 */
function isRunInProgress(runStatus: ChatRunStatus | undefined): boolean {
  return runStatus !== undefined && !isTerminalRunStatus({ status: runStatus });
}

/** Hooks UsageSummary calls; defaults to the real ones, a test hands in fakes. */
const defaultUsageSummaryHooks = { useT, useUsageSummary };
type UsageSummaryHooks = typeof defaultUsageSummaryHooks;

/** One "Done · 6m 29s · $0.41 · total $2.50" line from reported usage, never estimated (the total is
 * left off when `showTotal` is false). Partial usage stays partial; output tokens are available to
 * assistive technology and in the tooltip. */
export function UsageSummary({ usage, showTotal, message, approvalOpen, hooks = defaultUsageSummaryHooks, useI18nHook = useI18n }: { usage: ChatUsageSummary; showTotal: boolean; message?: ChatMessage; approvalOpen?: boolean } & { hooks?: UsageSummaryHooks | undefined; useI18nHook?: typeof useI18n }) {
  const t = hooks.useT();
  const { locale } = useI18nHook();
  const label = usageEndLabel({ usage, message, approvalOpen });
  const end = toolErrorEndLabel({ label, message });
  const { text, title, ariaLabel } = hooks.useUsageSummary({ usage }, { showTotal, label: end.key, labelValues: end.values });
  // An empty success summary stays hidden, but a terminal label or token count is useful on its own.
  if (!text && title === undefined && end.key === 'Done') return null;
  const hoverTitle = [messageTimeTitle({ at: message?.endedAt, locale }), title].filter(Boolean).join(' · ') || undefined;
  const footerText = [t(end.key, end.values), text].filter(Boolean).join(' · ');
  return (
    <div className="jini-message-usage" title={hoverTitle} role="note" aria-label={ariaLabel}>
      {label === 'Done' ? <span className="jini-message-usage-dot" aria-hidden>●</span> : null}
      {footerText}
    </div>
  );
}

function messageBlocks(
  { message, rows, registry, content = message.content }: { message: ChatMessage; rows: ToolTimelineRow[]; registry: ExtEventRendererRegistry; content?: string },
  { toolCallDisplay = 'show', includeThinking = false }: { toolCallDisplay?: ToolCallDisplay; includeThinking?: boolean } = {},
) {
  const blocks = interleaveMessageBlocks<ToolTimelineRow>(
    { events: message.events, content, rows },
    { slotOf: (ev) => registry.slot({ name: ev.name, data: ev.data }), includeThinking },
  );
  return blocks ? applyToolCallDisplay({ blocks, mode: toolCallDisplay }, { runFailed: message.runStatus === 'failed' }) : null;
}

/**
 * The flat layout's tool groups. Even when host text prevents interleaving, event ordering can still
 * prove tool recovery and reply boundaries, so hidden mode reconstructs the blocks from the events —
 * only for this display decision; the host's text is never replaced. Otherwise one flat list.
 * @complexity O(n) in events + rows.
 */
function flatToolGroups(
  { message, rows, registry, displayBlocks }: { message: ChatMessage; rows: ToolTimelineRow[]; registry: ExtEventRendererRegistry; displayBlocks: readonly MessageBlock<ToolTimelineRow>[] | null },
  { toolCallDisplay }: { toolCallDisplay: ToolCallDisplay },
): { rows: readonly ToolTimelineRow[]; key: string }[] {
  if (toolCallDisplay === 'hidden') {
    const recovery = displayBlocks
      ?? messageBlocks({ message, rows, registry, content: assistantContentFromEvents({ events: message.events ?? [] }) }, { toolCallDisplay });
    if (recovery) return recovery.flatMap((block) => (block.kind === 'tools' ? [{ rows: block.rows, key: block.key }] : []));
  }
  const flat = toolRowsForDisplay({ rows, mode: toolCallDisplay }, { runFailed: message.runStatus === 'failed' });
  return flat.length > 0 ? [{ rows: flat, key: 'tools' }] : [];
}

/** A tool server the run had to do without. The host's own sentence names it, so it is shown as sent. */
function UnavailableServerNotices({ events, t }: { events: readonly AgentEvent[]; t: ReturnType<typeof useT> }) {
  return <>{events.map((event, index) => event.kind === 'status' && event.label === 'mcp_server_unavailable' && event.detail
    ? <div key={index} className="jini-chat-pane__notice" role="status">{t(event.detail)}</div>
    : null)}</>;
}

/** A run that asked for delete approval but runs without it must not look protected. */
function UnprotectedDeleteNotice({ events, t }: { events: readonly AgentEvent[]; t: ReturnType<typeof useT> }) {
  const notice = events.find(event => event.kind === 'status' && event.label === 'native_delete_approval_unsupported');
  return notice?.kind === 'status' && notice.detail
    ? <div className="jini-chat-pane__notice" role="status">{t(notice.detail)}</div>
    : null;
}

function FullAccessNotice({ events, t }: { events: readonly AgentEvent[] | undefined; t: ReturnType<typeof useT> }) {
  const access = events?.find(event => event.kind === 'status' && event.label === 'full_cli_access');
  return access?.kind === 'status' && access.detail ? <div className="jini-chat-pane__notice" role="status">{t(access.detail)}</div> : null;
}

/** A host status belongs to the run that emitted it, regardless of the current picker selection. */
function RunContextNotices({ showAccess, events, useTHook = useT }: { showAccess: boolean; events: readonly AgentEvent[] | undefined } & { useTHook?: typeof useT }) {
  const t = useTHook();
  const modelNotApplied = events?.some(event => event.kind === 'status' && event.label === 'model_selection_unapplied');
  return <>
    {showAccess ? <FullAccessNotice events={events} t={t} /> : null}
    {modelNotApplied ? <div className="jini-chat-pane__notice" role="status">{t('The agent continued with its current model because the chosen model could not be applied.')}</div> : null}
    <UnprotectedDeleteNotice events={events ?? []} t={t} />
    <UnavailableServerNotices events={events ?? []} t={t} />
  </>;
}

/** The model's reasoning, folded under a "Thinking" summary so it never crowds the answer. */
export function ThinkingBlock({ text, useTHook = useT }: { text: string } & { useTHook?: typeof useT }) {
  const t = useTHook();
  if (!text.trim()) return null;
  return (
    <details className="jini-message-thinking">
      <summary>{t('Thinking')}</summary>
      <div className="jini-message-thinking__text">{text}</div>
    </details>
  );
}

/** A card a run drew ends with that run, whatever its events still show. After the run, only an approval
 * card the host still takes an answer for continues the chat. */
/* So the two are told apart: what the events show while the run goes on, for the renderers of its cards, and
 * the open approval after it, for the footer. That card is the host's; the events need not show it. */
function messageAwaitingAnswer(
  { runStreaming, runInProgress, events, approvalCards }: { runStreaming?: boolean; runInProgress: boolean; events: AgentEvent[] | undefined; approvalCards: MessageRowProps['approvalCards'] },
  { isAnsweredCard }: { isAnsweredCard?: IsAnsweredCard } = {},
): { awaitingAnswer: boolean; approvalOpen: boolean } {
  return {
    awaitingAnswer: runStreaming === true && runInProgress && isAwaitingAnswer({ events }, { isAnsweredCard }),
    approvalOpen: !runInProgress && approvalCards?.some(canAnswerCard) === true,
  };
}

export function AssistantMessageFooter(
  { message, usageEvent, showUsageTotal, terminalNotice, pending, runInProgress, runStreaming, runSending, sendingLabel, visibleContent, isAnsweredCard, approvalOpen, renderMessageActions, onFork, useTHook = useT }: {
    message: ChatMessage; usageEvent: ChatUsageSummary | undefined; showUsageTotal: boolean; terminalNotice: string | null;
    pending: boolean; runInProgress: boolean; runStreaming?: boolean; runSending: boolean; visibleContent: string; isAnsweredCard: IsAnsweredCard; approvalOpen: boolean;
    sendingLabel: string | undefined; renderMessageActions?: MessageRowProps['renderMessageActions']; onFork?: MessageRowProps['onFork'];
  } & { useTHook?: typeof useT },
) {
  const t = useTHook();
  return <>
      {pending || runInProgress ? null : <FinishedMessageDetails {...{ message, visibleContent, renderMessageActions, onFork, t }} />}
      {usageEvent ? <UsageSummary usage={usageEvent} showTotal={showUsageTotal} message={message}
        approvalOpen={approvalOpen} /> : null}
      {terminalNotice ? <TerminalNotice message={message} notice={terminalNotice} /> : null}
      <RunTimingDetails events={message.events} inProgress={runInProgress} />
      {runInProgress ? <RunActivityLine runKey={message.runId} startedAt={message.startedAt} events={message.events} active={pending || (runStreaming === true && runInProgress)} isAnsweredCard={isAnsweredCard}
        sending={runSending} sendingLabel={sendingLabel} /> : null}
  </>;
}

function FinishedMessageDetails({ message, visibleContent, renderMessageActions, onFork, t }: {
  message: ChatMessage; visibleContent: string; renderMessageActions: MessageRowProps['renderMessageActions'];
  onFork: MessageRowProps['onFork']; t: ReturnType<typeof useT>;
}) {
  return <>
        <div className="jini-message-actions jini-message-actions--assistant">
          <CopyMessageButton text={visibleContent} label={t('Copy message')} />
          <ForkMessageButton messageId={message.id} onFork={onFork} />
          {/* Extension seam: thumbs-up/thumbs-down join here next, as siblings after copy and fork,
              same .jini-message-action-btn ghost icon-button shape and fixed left-to-right order
              (copy, fork, thumbs-up, thumbs-down). Fork is host-wired: the host opens the new chat.
              Feedback stays unbuilt until its storage exists; hosts can add their own controls here. */}
          {renderMessageActions?.(message)}
        </div>
    <RunTiming message={message} />
  </>;
}

/** Stable empty list for a message with no attachments. */
const NO_ATTACHMENTS: readonly ChatAttachment[] = [];

/** The display props `MessageRow` defaults, resolved — what `AssistantMessageRow` renders from. */
type ResolvedMessageRowProps = MessageRowProps
  & Required<Pick<MessageRowProps, 'showUsageTotal' | 'showUsageLine' | 'toolCallDisplay' | 'showThinking' | 'runStreaming' | 'runSending' | 'runSucceeded' | 'questionFormInteractive'>>;

type AssistantBlock = MessageBlock<ToolTimelineRow>;

/**
 * Memoized so a transcript re-render (a streaming update to the newest message, or a parent that
 * re-renders per composer keystroke) only re-renders rows whose props actually changed. Messages
 * are replaced, never mutated, so identity is a sound change signal.
 */
export const MessageRow: React.NamedExoticComponent<MessageRowProps & { useSurfaceAnswerContextsHook?: typeof useSurfaceAnswerContexts }> = memo(function MessageRow({
  useSurfaceAnswerContextsHook = useSurfaceAnswerContexts, ...props
}: MessageRowProps & { useSurfaceAnswerContextsHook?: typeof useSurfaceAnswerContexts }) {
  const answerContexts = useSurfaceAnswerContextsHook({ events: props.message.events });
  const message = useMemo(() => props.message.events === undefined ? props.message : {
    ...props.message, events: projectAcceptedInputEvents({ events: props.message.events }, answerContexts),
  }, [props.message, answerContexts]);
  const row = message.role === 'user'
    ? <UserMessageRow {...props} message={message} />
    : <AssistantMessageRow {...resolveDisplayProps(props)} message={message} />;
  return <>
    <FileRunContext.Provider value={message.role === 'assistant' ? message.runId : undefined}>{row}</FileRunContext.Provider>
    {props.approvalCards?.map(card => <ApprovalCard key={JSON.stringify([props.approvalConversationId, card.card.id])} {...card} />)}
  </>;
});

/** `MessageRow`'s display props with their defaults applied, ready for `AssistantMessageRow`. */
function resolveDisplayProps(props: MessageRowProps, _options = {}): ResolvedMessageRowProps {
  const {
    showUsageTotal = true,
    showUsageLine = true,
    toolCallDisplay = 'show',
    showThinking = false,
    runStreaming = false,
    runSending = false,
    runSucceeded = false,
    questionFormInteractive = false,
  } = props;
  return { ...props, showUsageTotal, showUsageLine, toolCallDisplay, showThinking, runStreaming, runSending, runSucceeded, questionFormInteractive };
}

function SentAttachments({ message, onOpen, renderAttachment }: Pick<MessageRowProps, 'message'> & { renderAttachment: MessageRowProps['renderAttachment']; onOpen: ReturnType<typeof useAttachmentGallery>['open'] }) {
  if (!message.attachments?.length && !message.folders?.length) return null;
  return (
    <div className="jini-message-attachments">
      {/* Images this browser still holds draw as thumbnails; everything else is a filename chip. */}
      <FolderChips folders={message.folders} />
      {(message.attachments ?? []).map((a) => (
        <SentAttachmentButton key={a.path} attachment={a} onOpen={onOpen} renderAttachment={renderAttachment} />
      ))}
    </div>
  );
}

/** Hooks UserMessageRow calls; defaults to the real ones, a test hands in fakes. */
const defaultUserMessageRowHooks = { useT, useAttachmentGallery };
type UserMessageRowHooks = typeof defaultUserMessageRowHooks;

function UserMessageRow({ message, notice, renderAttachment, renderMessageActions, onFork, hooks = defaultUserMessageRowHooks, useI18nHook = useI18n }: Pick<MessageRowProps, 'message' | 'notice' | 'renderAttachment' | 'renderMessageActions' | 'onFork'> & { hooks?: UserMessageRowHooks | undefined; useI18nHook?: typeof useI18n }) {
  const t = hooks.useT();
  // Which attachment chip (if any) this row's preview modal is open for. Row-local, not
  // module-level: two attachments in the same message can never be "open" at once, but two
  // different messages opening their own attachments independently is fine and expected.
  // Previous/next steps through this message's images only.
  const gallery = hooks.useAttachmentGallery({ attachments: message.attachments ?? NO_ATTACHMENTS });
  const { locale } = useI18nHook();
  return (
    <div
      className="jini-message jini-message-user"
      data-message-id={message.id}
      data-agent-element={`chat-message-${message.id}`}
      data-agent-role="region"
      data-agent-label="A message from the user"
    >
      <SentAttachments message={message} onOpen={gallery.open} renderAttachment={renderAttachment} />
      <div className="jini-message-content" title={messageTimeTitle({ at: message.createdAt, locale })}>{message.content}</div>
      {notice ? <div className="jini-message-notice" role="status">{notice}</div> : null}
      <div className="jini-message-actions jini-message-actions--user">
        <CopyMessageButton text={message.content} label={t('Copy message')} />
        <ForkMessageButton messageId={message.id} onFork={onFork} />{renderMessageActions?.(message)}
      </div>
      {gallery.opened ? (
        <AttachmentPreviewModal attachment={gallery.opened} onClose={gallery.close} navigation={gallery.navigation} />
      ) : null}
    </div>
  );
}

// A validated extension may already show the explanation. Keep the generic fallback when its
// renderer is absent or refuses the payload, so malformed history never hides a failed turn.
function assistantTerminalNotice({ message, runStreaming, runSucceeded, extGroups, registry }: {
  message: ChatMessage; runStreaming?: boolean; runSucceeded?: boolean;
  extGroups: readonly ExtEventGroup[]; registry: ExtEventRendererRegistry;
}, _options = {}) {
  const extensionExplainsFailure = !runStreaming && !runSucceeded && extGroups.some(group => registry.hasTerminalNotice(group));
  return extensionExplainsFailure ? null : terminalMessageNotice({ message }, {});
}

/** Only a completed reply without footer usage can own the final inline usage label. */
function lastFinishedReplyIndex({ runInProgress, usage }: {
  runInProgress: boolean; usage: ReturnType<typeof usageLayout>;
}, _options = {}) {
  return !runInProgress && !usage.footer ? usage.replies.findLastIndex(value => value !== undefined) : -1;
}

/** First verify ordering against the original text, then remove artifacts inside their own blocks.
 * If an artifact spans a block boundary, keep the flat display that can strip it safely. */
function stripOrderedArtifacts(blocks: readonly AssistantBlock[] | null, visibleContent: string): readonly AssistantBlock[] | null {
  if (!blocks) return null;
  const textParts: string[] = [];
  const visible = blocks.map(block => {
    if (block.kind !== 'text') return block;
    const text = stripArtifact({ content: block.text }, { trim: false, all: true });
    textParts.push(text);
    return text === block.text ? block : { ...block, text };
  });
  // The stored projection can insert paragraph separators where the blocks render a card.
  const ordered = textParts.join('').replace(/\s/g, '');
  return ordered === visibleContent.replace(/\s/g, '') ? visible : null;
}

/** Hooks AssistantMessageRow calls; defaults to the real ones, a test hands in fakes. */
const defaultAssistantMessageRowHooks = { useExtEventRendererRegistry, useMessageUsage, useToolTimeline, useExtEventGroups, useAnsweredCards, useAssistantMessageRenderers };
type AssistantMessageRowHooks = typeof defaultAssistantMessageRowHooks;

function AssistantMessageRow({
  showAccessNotice = true,
  notice,
  message,
  usageSummary,
  showUsageTotal,
  showUsageLine,
  toolCallDisplay,
  showThinking,
  runStreaming,
  runSending,
  sendingLabel,
  runSucceeded,
  questionFormInteractive,
  questionFormSubmittedAnswers,
  onQuestionFormSubmit,
  projectFileNames,
  approvalCards,
  onRequestOpenFile, onRetryToolCall, renderMessageActions, onFork, hooks = defaultAssistantMessageRowHooks, report,
}: ResolvedMessageRowProps & { hooks?: AssistantMessageRowHooks | undefined }) {
  const registry = hooks.useExtEventRendererRegistry();
  const messageUsage = hooks.useMessageUsage({ message, ...(usageSummary === undefined ? {} : { summary: usageSummary }) });
  const timeline = hooks.useToolTimeline({ events: message.events }, { runStreaming, runSucceeded });
  const extGroups = hooks.useExtEventGroups({ events: message.events }, { slotOf: (name, data) => registry.slot({ name, data }) });
  const answeredCards = hooks.useAnsweredCards({ slotOf: registry.slot, events: message.events ?? [], groups: extGroups, runStreaming, runStatus: message.runStatus });

  const terminalNotice = assistantTerminalNotice({ message, runStreaming, runSucceeded, extGroups, registry });
  const visibleContent = stripArtifact({ content: message.content }, { all: true });

  const displayBlocks = messageBlocks({ message, rows: timeline.rows, registry }, { toolCallDisplay, includeThinking: showThinking });
  const blocks = visibleContent === message.content ? displayBlocks : stripOrderedArtifacts(displayBlocks, visibleContent);
  const pending = isPendingWithNoContent(message, visibleContent, timeline.rows.length);
  const runInProgress = isRunInProgress(message.runStatus);
  const { awaitingAnswer, approvalOpen } = messageAwaitingAnswer({ runStreaming, runInProgress, events: message.events, approvalCards }, { isAnsweredCard: answeredCards.isAnsweredCard });
  const usage = usageLayout({ usage: messageUsage, interleaved: blocks !== null, runInProgress }, {
    runStreaming: runStreaming && !isTerminalRunStatus({ status: message.runStatus }),
  });
  const footerUsage = showUsageLine ? usage.footer : undefined;
  const lastFinishedReply = lastFinishedReplyIndex({ runInProgress, usage });

  // Only the flat layout consumes these projections; ordered blocks already own their rows.
  const fallback = blocks === null ? {
    tools: flatToolGroups({ message, rows: timeline.rows, registry, displayBlocks }, { toolCallDisplay }),
    extGroups: extGroups.filter(group => group.name !== MID_RUN_USER_MESSAGE_EXT_EVENT_NAME),
  } : undefined;
  const { renderBlock, renderExtGroup, renderAssistantSection } = hooks.useAssistantMessageRenderers({
    message, rows: timeline.rows, runStreaming, runSucceeded, projectFileNames, onRequestOpenFile, onRetryToolCall,
    toolCallDisplay, registry, answeredCards, runInProgress, awaitingAnswer, approvalOpen, questionFormInteractive,
    questionFormSubmittedAnswers, onQuestionFormSubmit, usage, showUsageLine, showUsageTotal,
    lastFinishedReply, extGroups, footerUsage, terminalNotice, pending, runSending, sendingLabel,
    visibleContent, fallback, notice, UsageSummary, ThinkingBlock, AssistantMessageFooter, renderMessageActions, onFork,
  }, { report });
  // The lossless fallback keeps the host's text intact; user receipts still own separate rows,
  // in their original receipt order, outside the assistant's actions and usage footer.
  // Keep the same child-array nesting as the interleaved path so React preserves the footer.
  if (blocks === null) return <>
    <RunContextNotices showAccess={showAccessNotice} events={message.events} />
    {[renderAssistantSection({ section: null, key: message.id, footer: true })]}
    {extGroups.filter(group => group.name === MID_RUN_USER_MESSAGE_EXT_EVENT_NAME).map(renderExtGroup)}
  </>;
  // A reply boundary without reported usage renders nothing; it must not create an empty row's gap.
  const visibleBlocks = blocks.filter(block => block.kind !== 'reply-end' || (showUsageLine && usage.replies[block.index] !== undefined));
  const { sections, footerIndex } = transcriptSections({ blocks: visibleBlocks, runInProgress });
  return <><RunContextNotices showAccess={showAccessNotice} events={message.events} />{sections.map((section, index) => isUserSection({ section })
    ? <React.Fragment key={section[0]!.key}>{section.map(renderBlock)}</React.Fragment>
    : renderAssistantSection({ section, key: section[0]?.key ?? message.id, footer: index === footerIndex }))}</>;
}

/** Place the one footer on the last assistant section, never below a completed trailing input. */
function transcriptSections({ blocks, runInProgress }: {
  blocks: readonly AssistantBlock[]; runInProgress: boolean;
}, _options = {}) {
  const sections = splitMidRunBlocks({ blocks });
  if (sections.length === 0) sections.push([]);
  // A live trailing input starts the next reply. A completed run needs no empty assistant row
  // (its actions/usage used to leave a large gap below the final user bubble).
  if (runInProgress && isUserSection({ section: sections.at(-1) })) sections.push([]);
  const footerIndex = sections.findLastIndex(section => !isUserSection({ section }));
  return { sections, footerIndex };
}

/** A user receipt occupies its own section; every other block belongs to an assistant row. */
function isUserSection({ section }: { section: readonly AssistantBlock[] | undefined }, _options = {}): boolean {
  const block = section?.[0];
  return block?.kind === 'ext' && block.name === MID_RUN_USER_MESSAGE_EXT_EVENT_NAME;
}

/** Hooks RunActivityLine calls; defaults to the real ones, a test hands in fakes. */
const defaultRunActivityLineHooks = { useT, useRunActivity };
type RunActivityLineHooks = typeof defaultRunActivityLineHooks;

/**
 * The live "what is it doing" line under a running reply (see `core/run-activity.ts`). Replaces the
 * old "Thinking…" placeholder, which vanished for good as soon as the first tool row appeared.
 * Kept a separate component so its one-second tick re-renders only this line, not the whole row.
 * A host's already-localized sending label is used verbatim until acceptance.
 */
function RunActivityLine({ events, active, startedAt, runKey, isAnsweredCard, sending, sendingLabel, hooks = defaultRunActivityLineHooks }: { events: AgentEvent[] | undefined; active: boolean; startedAt: number | undefined; runKey: string | undefined; isAnsweredCard: IsAnsweredCard; sending: boolean; sendingLabel: string | undefined } & { hooks?: RunActivityLineHooks | undefined }) {
  const t = hooks.useT();
  const activityLabel = hooks.useRunActivity({ events, active, startedAt, runKey }, { isAnsweredCard });
  // Until the server accepts the start the turn is still on its way: "Thinking…" there read as the
  // model working while the text had not even arrived (owner, 2026-10-27). No timeout.
  const continuing = continuingRunNotice({ events, active }, {});
  const label = active && sending ? sendingLabel ?? t('Sending…') : continuing === null ? activityLabel : t(continuing);
  if (label === null) return null;
  return (
    <div className="jini-message-pending jini-run-activity" aria-live="off">
      {label}
    </div>
  );
}
