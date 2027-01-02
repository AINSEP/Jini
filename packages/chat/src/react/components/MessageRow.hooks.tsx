import { ReplyScreen } from './ReplyScreen.js';
import { splitScreenFences } from '../../core/screen-fences.js';
import type { Logger } from '@jini-ai/core/primitives';
import React, { type ReactNode } from 'react';
import { SLOW_RUN_EVENT_NAME, splitOnQuestionForms } from '../../core/index.js';
import type { ChatMessage } from '../../core/index.js';
import type { ToolTimelineRow } from '../hooks/useToolTimeline.js';
import type { ExtEventGroup } from '../hooks/useExtEventGroups.js';
import type { AnsweredCards } from '../hooks/useAnsweredCards.js';
import type { ExtEventRendererRegistry } from '../ext-event-renderer-registry.js';
import type { MessageBlock } from '../message-blocks.js';
import { retriedToolRowIds, type ToolCallDisplay } from '../tool-call-display.js';
import type { usageLayout } from './MessageRow.usage.js';
import type { MessageRowProps, UsageSummary as UsageSummaryComponent, ThinkingBlock as ThinkingBlockComponent, AssistantMessageFooter as AssistantMessageFooterComponent } from './MessageRow.js';
import { MidRunUserMessage, MID_RUN_USER_MESSAGE_EXT_EVENT_NAME } from './MidRunUserMessage.js';
import { SlowRunNotice } from './SlowRunNotice.js';
import { ExtEventErrorBoundary, useChatExtensionReporter, type ChatExtensionReporter } from './ExtEventErrorBoundary.js';
import { Markdown } from './Markdown.js';
import { ToolCard } from './ToolCard.js';
import { QuestionForm } from './QuestionForm.js';
import { ToolCallGroup } from './ToolCallGroup.js';

type AssistantBlock = MessageBlock<ToolTimelineRow>;

/** Preserve optional render-prop presence for custom extension renderers. */
function answerRenderProps({ answeredCards, slot, answerText }: {
  answeredCards: AnsweredCards; slot: string; answerText: string | undefined;
}, _options = {}) {
  return { ...(answeredCards.isRecorded(slot) ? { answerRecorded: true } : {}),
    ...(answerText === undefined ? {} : { answerText }) };
}

/** The owning call, and how many slots of this renderer it filled (one batched call, several cards). */
function callRenderProps({ group, groups }: { group: ExtEventGroup; groups: readonly ExtEventGroup[] }, _options = {}) {
  const { call, name } = group;
  if (call === undefined) return {};
  return { call, callSurfaceCount: groups.filter(other => other.name === name && other.call?.id === call.id).length };
}

type AssistantRendererInputs = {
  notice?: string | undefined;
  message: ChatMessage; rows: ToolTimelineRow[]; runStreaming: boolean; runSucceeded: boolean;
  projectFileNames: MessageRowProps['projectFileNames']; onRequestOpenFile: MessageRowProps['onRequestOpenFile']; onRetryToolCall?: MessageRowProps['onRetryToolCall']; toolCallDisplay: ToolCallDisplay;
  registry: ExtEventRendererRegistry; answeredCards: AnsweredCards; runInProgress: boolean; awaitingAnswer: boolean; approvalOpen: boolean;
  questionFormInteractive: boolean; questionFormSubmittedAnswers: MessageRowProps['questionFormSubmittedAnswers']; onQuestionFormSubmit: MessageRowProps['onQuestionFormSubmit'];
  usage: ReturnType<typeof usageLayout>; showUsageLine: boolean; showUsageTotal: boolean; lastFinishedReply: number;
  extGroups: ExtEventGroup[]; footerUsage: ReturnType<typeof usageLayout>['footer']; terminalNotice: string | null; pending: boolean; runSending: boolean;
  sendingLabel: string | undefined; visibleContent: string; fallback: { tools: { rows: readonly ToolTimelineRow[]; key: string }[]; extGroups: ExtEventGroup[] } | undefined;
  renderMessageActions: MessageRowProps['renderMessageActions']; onFork: MessageRowProps['onFork'];
  UsageSummary: typeof UsageSummaryComponent; ThinkingBlock: typeof ThinkingBlockComponent; AssistantMessageFooter: typeof AssistantMessageFooterComponent;
};

type RendererLogging = { report?: Pick<Logger, 'error'> | undefined };
type AssistantSection = { section: readonly AssistantBlock[] | null; key: string; footer: boolean };
type AssistantMessageRenderers = {
  renderBlock: (block: AssistantBlock) => ReactNode;
  renderExtGroup: (group: ExtEventGroup) => React.JSX.Element | null;
  renderAssistantSection: (section: AssistantSection) => React.JSX.Element;
};
type RenderTools = (rows: readonly ToolTimelineRow[], key?: string) => React.JSX.Element;
type RenderTextSegments = (text: string, keyPrefix: string) => ReactNode;

/** Build the assistant transcript renderers with the current row's state and host callbacks. */
export function useAssistantMessageRenderers(input: AssistantRendererInputs, logging: RendererLogging = {}): AssistantMessageRenderers {
  const reporter = useChatExtensionReporter();
  const renderTools = createToolRenderer(input, logging);
  const renderExtGroup = createExtGroupRenderer({ input, reporter }, logging);
  const renderText = createTextRenderer(input);
  const renderTextSegments: RenderTextSegments = (text, key) =>
    splitScreenFences({ text, streaming: input.runStreaming }).map((part, index) =>
      part.kind === 'text' ? renderText(part.text, key + '-' + index)
        : <ReplyScreen key={key + '-screen-' + part.slot} block={part} streaming={input.runStreaming} />);
  const { message, usage, showUsageLine, showUsageTotal, lastFinishedReply, extGroups, UsageSummary, ThinkingBlock } = input;

  // A mid-run bubble is its own transcript row, so it skips the ext-events wrapper and its spacing.
  const renderExtBlock = (block: Extract<AssistantBlock, { kind: 'ext' }>): ReactNode => {
    const group = extGroups.find((g) => g.slot === block.slot);
    if (!group) return null;
    if (group.name === MID_RUN_USER_MESSAGE_EXT_EVENT_NAME) return <React.Fragment key={block.key}>{renderExtGroup(group)}</React.Fragment>;
    return (
      <div className="jini-message-ext-events" key={block.key}>
        {renderExtGroup(group)}
      </div>
    );
  };

  const renderBlock = (block: AssistantBlock): ReactNode => {
    if (block.kind === 'text') {
      return <React.Fragment key={block.key}>{renderTextSegments(block.text, block.key)}</React.Fragment>;
    }
    if (block.kind === 'reply-end') {
      const reply = usage.replies[block.index];
      // A trailing input may have no reply: its predecessor's usage belongs above that input.
      if (!reply || !showUsageLine) return null;
      return <UsageSummary key={block.key} usage={reply} showTotal={showUsageTotal}
        {...(block.index === lastFinishedReply ? { message } : {})} />;
    }
    if (block.kind === 'tools') return renderTools(block.rows, block.key);
    if (block.kind === 'thinking') return <ThinkingBlock key={block.key} text={block.text} />;
    return renderExtBlock(block);
  };

  const renderAssistantSection = createSectionRenderer({
    input, renderers: { renderBlock, renderExtGroup, renderTextSegments, renderTools },
  });
  return { renderBlock, renderExtGroup, renderAssistantSection };
}

function createToolRenderer({
  message, rows, runStreaming, runSucceeded, projectFileNames, onRequestOpenFile, onRetryToolCall, toolCallDisplay,
}: Pick<AssistantRendererInputs, 'message' | 'rows' | 'runStreaming' | 'runSucceeded' | 'projectFileNames' | 'onRequestOpenFile' | 'onRetryToolCall' | 'toolCallDisplay'>,
{ report }: RendererLogging = {}): RenderTools {
  const retriedRows = retriedToolRowIds({ rows });
  const renderToolCard = (row: ToolTimelineRow) => (
    <ToolCard
      key={row.id} report={report}
      retried={retriedRows.has(row.id)}
      use={row.use}
      result={row.result}
      runStreaming={runStreaming}
      runSucceeded={runSucceeded}
      {...(projectFileNames !== undefined ? { projectFileNames } : {})}
      {...(onRequestOpenFile !== undefined ? { onRequestOpenFile } : {})}
      {...(onRetryToolCall ? { onRetry: () => onRetryToolCall({ messageId: message.id, toolUseId: row.use.id, toolName: row.use.name }) } : {})}
    />
  );

  // Hidden mode reuses the same disclosure and card renderer for unrecovered failures.
  return (rows, key) => (toolCallDisplay !== 'show'
    ? <ToolCallGroup key={key} rows={rows} renderRow={renderToolCard} failureOnly={toolCallDisplay === 'hidden'} />
    : <div className="jini-message-tools" key={key}>{rows.map(renderToolCard)}</div>);
}

function createExtGroupRenderer({
  input: { message, registry, answeredCards, runInProgress, awaitingAnswer, runSucceeded, extGroups }, reporter,
}: {
  input: Pick<AssistantRendererInputs, 'message' | 'registry' | 'answeredCards' | 'runInProgress' | 'awaitingAnswer' | 'runSucceeded' | 'extGroups'>;
  reporter: ChatExtensionReporter | undefined;
}, { report }: RendererLogging = {}): AssistantMessageRenderers['renderExtGroup'] {
  return (group) => {
    const transcriptRow = group.name === MID_RUN_USER_MESSAGE_EXT_EVENT_NAME;
    const renderer = registry.get({ name: group.name });
    if (!renderer && group.name === MID_RUN_USER_MESSAGE_EXT_EVENT_NAME) return <MidRunUserMessage key={group.slot} events={group.events} runStreaming={runInProgress} transcriptRow />;
    if (!renderer && group.name === SLOW_RUN_EVENT_NAME && answeredCards.runStreaming && !runSucceeded && !awaitingAnswer) return <SlowRunNotice key={group.slot} events={group.events} />;
    if (!renderer) return null;
    const answerText = answeredCards.answerText(group.slot);
    const renderNode = (): ReactNode => renderer({
      name: group.name,
      events: group.events,
      runStreaming: group.name === MID_RUN_USER_MESSAGE_EXT_EVENT_NAME ? runInProgress : answeredCards.runStreaming,
      ...(group.name === MID_RUN_USER_MESSAGE_EXT_EVENT_NAME ? { transcriptRow: true } : {}),
      runSucceeded,
      awaitingAnswer,
      runId: message.runId,
      ...callRenderProps({ group, groups: extGroups }),
      answered: answeredCards.isAnswered(group.slot),
      onAnswered: () => answeredCards.markAnswered(group.slot),
      onAnswerText: (text) => answeredCards.markAnswered(group.slot, text),
      ...answerRenderProps({ answeredCards, slot: group.slot, answerText }),
    });
    return (
      // `key` includes the event count so a group that failed on an earlier, shorter event list
      // gets a fresh boundary instance (not the still-tripped one) once a new event actually
      // arrives for it, instead of staying tombstoned for the message's whole lifetime.
      <ExtEventErrorBoundary key={`${group.slot}:${group.events.length}`} name={group.name} report={report} reporter={reporter}>
        <ExtensionContent renderNode={renderNode} transcriptRow={transcriptRow} />
      </ExtEventErrorBoundary>
    );
  };
}

function createTextRenderer({
  questionFormInteractive, questionFormSubmittedAnswers, onQuestionFormSubmit,
}: Pick<AssistantRendererInputs, 'questionFormInteractive' | 'questionFormSubmittedAnswers' | 'onQuestionFormSubmit'>): RenderTextSegments {
  return (text, keyPrefix) =>
    splitOnQuestionForms({ input: text }).map((segment, i) => {
      if (segment.kind === 'text') return segment.text.trim() ? (
          <div className="jini-message-content" key={`${keyPrefix}-${i}`}>
            <Markdown>{segment.text}</Markdown>
          </div>
        ) : null;
      return (
        <QuestionForm
          key={`${keyPrefix}-${i}`}
          form={segment.form}
          interactive={questionFormInteractive}
          {...(questionFormSubmittedAnswers !== undefined ? { submittedAnswers: questionFormSubmittedAnswers } : {})}
          {...(onQuestionFormSubmit !== undefined ? { onSubmit: onQuestionFormSubmit } : {})}
        />
      );
    });
}

function createSectionRenderer({
  input: { message, notice, footerUsage, showUsageTotal, terminalNotice, pending, runInProgress, runStreaming, runSending, sendingLabel, visibleContent, answeredCards, approvalOpen, fallback, AssistantMessageFooter, renderMessageActions, onFork },
  renderers: { renderBlock, renderExtGroup, renderTextSegments, renderTools },
}: {
  input: Pick<AssistantRendererInputs, 'message' | 'notice' | 'footerUsage' | 'showUsageTotal' | 'terminalNotice' | 'pending' | 'runInProgress' | 'runStreaming' | 'runSending' | 'sendingLabel' | 'visibleContent' | 'answeredCards' | 'approvalOpen' | 'fallback' | 'AssistantMessageFooter' | 'renderMessageActions' | 'onFork'>;
  renderers: Pick<AssistantMessageRenderers, 'renderBlock' | 'renderExtGroup'> & { renderTextSegments: RenderTextSegments; renderTools: RenderTools };
}): AssistantMessageRenderers['renderAssistantSection'] {
  const finished = !pending && !runInProgress;
  const noticeElement = notice ? <div className="jini-message-notice" role="status">{notice}</div> : null;
  // The live footer follows the run as transcript sections split; its clock must not remount.
  return ({ section, key, footer }) => (
    <div
      key={footer ? message.id : key}
      className="jini-message jini-message-assistant"
      data-message-id={message.id}
      data-run-status={message.runStatus}
      data-finished={footer && finished ? true : undefined}
      data-agent-element={`chat-message-${message.id}`}
      data-agent-role="region"
      data-agent-label="A reply from the assistant"
    >
      {message.agentName ? <div className="jini-message-agent">{message.agentName}</div> : null}
      {section
        ? section.map(renderBlock)
        : (
          <>
            {renderTextSegments(visibleContent, 'text')}
            {fallback?.tools.map((group) => renderTools(group.rows, group.key))}
            {fallback && fallback.extGroups.length > 0 ? <div className="jini-message-ext-events">{fallback.extGroups.map(renderExtGroup)}</div> : null}
          </>
        )}
      {footer && <>
        {noticeElement}
        <AssistantMessageFooter {...{ message, usageEvent: footerUsage, showUsageTotal, terminalNotice, pending, runInProgress, runStreaming, runSending, sendingLabel, visibleContent, renderMessageActions, onFork, approvalOpen, isAnsweredCard: answeredCards.isAnsweredCard }} />
      </>}
    </div>
  );
}


// Invoke custom renderers inside the boundary so an eager callback throw stays in its transcript slot.
function ExtensionContent({ renderNode, transcriptRow }: { renderNode: () => ReactNode; transcriptRow: boolean }): ReactNode {
  const node = renderNode();
  return !node || transcriptRow ? node : <div className="jini-message-extension">{node}</div>;
}
