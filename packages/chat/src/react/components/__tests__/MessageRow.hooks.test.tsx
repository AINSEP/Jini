import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { createExtEventRendererRegistry } from '../../ext-event-renderer-registry.js';
import { useAnsweredCards } from '../../hooks/useAnsweredCards.js';
import { AssistantMessageFooter, ThinkingBlock, UsageSummary } from '../MessageRow.js';
import { useAssistantMessageRenderers } from '../MessageRow.hooks.js';

type RendererInput = Parameters<typeof useAssistantMessageRenderers>[0];
const reply = { kind: 'usage' as const, costUsd: 0.25, totalCostUsd: 0.75 };

/** Exercise the exported block renderer's contract independently of MessageRow's upstream filter. */
function ReplyBoundary({ usage, showUsageLine }: Pick<RendererInput, 'usage' | 'showUsageLine'>) {
  const registry = createExtEventRendererRegistry({});
  const answeredCards = useAnsweredCards({ slotOf: registry.slot, runStreaming: false, runStatus: 'succeeded' });
  const { renderBlock } = useAssistantMessageRenderers({
    message: { id: 'reply-boundary', role: 'assistant', content: 'Saved answer.', runStatus: 'succeeded' },
    rows: [], runStreaming: false, runSucceeded: true, projectFileNames: undefined, onRequestOpenFile: undefined,
    toolCallDisplay: 'show', registry, answeredCards, runInProgress: false, awaitingAnswer: false,
    questionFormInteractive: false, questionFormSubmittedAnswers: undefined, onQuestionFormSubmit: undefined,
    usage, showUsageLine, showUsageTotal: true, lastFinishedReply: 0, extGroups: [], footerUsage: undefined,
    terminalNotice: null, pending: false, runSending: false, sendingLabel: undefined, visibleContent: 'Saved answer.',
    flatTools: [], flatExtGroups: [], UsageSummary, ThinkingBlock, AssistantMessageFooter,
  });
  return <section aria-label="Saved reply">Saved answer.{renderBlock({ kind: 'reply-end', key: 'reply-end-0', index: 0 })}</section>;
}

it('omits a reply boundary without usage while retaining the saved answer', () => {
  const { container, rerender } = render(<ReplyBoundary usage={{ footer: undefined, replies: [reply] }} showUsageLine />);
  expect(container.querySelector('.jini-message-usage')?.textContent).toBe('●Done · $0.25 · total $0.75');
  rerender(<ReplyBoundary usage={{ footer: undefined, replies: [] }} showUsageLine />);
  expect(screen.getByRole('region', { name: 'Saved reply' }).textContent).toBe('Saved answer.');
  expect(container.querySelector('.jini-message-usage')).toBeNull();
});

it('omits a populated reply usage line when the host disables usage display', () => {
  const { container, rerender } = render(<ReplyBoundary usage={{ footer: undefined, replies: [reply] }} showUsageLine />);
  expect(container.querySelector('.jini-message-usage')?.textContent).toBe('●Done · $0.25 · total $0.75');
  rerender(<ReplyBoundary usage={{ footer: undefined, replies: [reply] }} showUsageLine={false} />);
  expect(screen.getByRole('region', { name: 'Saved reply' }).textContent).toBe('Saved answer.');
  expect(container.querySelector('.jini-message-usage')).toBeNull();
});
