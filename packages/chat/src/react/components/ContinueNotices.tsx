/**
 * Transcript-end prompts to carry on: "Continue" after a run stopped at its tool-step budget, and
 * "Continue in new chat" once the context is large (200k input tokens, then every further 50k).
 * The rules live in `core/continue-notices.ts`; this only renders them and calls the host's handlers.
 */
import { useState } from 'react';
import { contextContinueLevel, latestInputTokens, toolTurnCapMessageId } from '../../core/continue-notices.js';
import { MAX_TOOL_TURNS_REASON } from '../../core/run-events/entry.js';
import type { ChatMessage } from '../../core/index.js';
import { useT } from '../hooks/context.js';
import type { ForkMessageHandler } from './ForkMessageButton.js';

export interface ContinueNoticesProps {
  messages: readonly ChatMessage[];
  /** Sends the "Continue" message through the pane's own send path. Absent: no Continue button. */
  onContinueRun?: (() => void) | undefined;
  /** The host's fork-from-message handler (the same one the per-message fork button uses). Absent: no new-chat notice. */
  onFork?: ForkMessageHandler | undefined;
  useTHook?: typeof useT;
}

// The cap rule only admits the last message. Never borrow a count from a previous run.
function cappedToolTurns(message: ChatMessage | undefined) {
  const event = message?.events?.findLast(item => item.kind === 'status' && item.code === MAX_TOOL_TURNS_REASON);
  return event?.kind === 'status' ? event.data?.toolTurns : undefined;
}

/** Renders nothing when neither prompt applies. */
export function ContinueNotices({ messages, onContinueRun, onFork, useTHook = useT }: ContinueNoticesProps) {
  const t = useTHook();
  // A dismissed level stays hidden until the context grows to the next 50k step.
  const [dismissedLevel, setDismissedLevel] = useState(0);
  const level = contextContinueLevel({ inputTokens: latestInputTokens({ messages }) });
  const lastMessageId = messages[messages.length - 1]?.id;
  const showNewChat = onFork !== undefined && lastMessageId !== undefined && level > dismissedLevel;
  const showContinue = onContinueRun !== undefined && toolTurnCapMessageId({ messages }) !== null;
  const toolTurns = showContinue ? cappedToolTurns(messages.at(-1)) : undefined;
  if (!showNewChat && !showContinue) return null;
  const why = t('Long chats get slower, cost more and are less accurate. A new chat starts fresh.');
  return (
    <div className="jini-chat-pane__notice jini-continue-notices" role="status">
      {typeof toolTurns === 'number' ? <span>{t('Stopped after {n} tool turns.', { n: toolTurns })}</span> : null}
      {showContinue ? (
        <button type="button" className="jini-continue-notices__btn" onClick={() => onContinueRun()}>{t('Continue')}</button>
      ) : null}
      {showNewChat ? (
        <>
          <span>{t('This chat is getting long.')}</span>
          <button type="button" className="jini-continue-notices__btn" title={why} aria-label={`${t('Continue in new chat')}. ${why}`}
            onClick={() => onFork({ messageId: lastMessageId })}>{t('Continue in new chat')}</button>
          <button type="button" className="jini-continue-notices__btn" onClick={() => setDismissedLevel(level)}>{t('Dismiss')}</button>
        </>
      ) : null}
    </div>
  );
}
