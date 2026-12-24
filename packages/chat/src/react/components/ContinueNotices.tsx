/**
 * Transcript-end prompts to carry on: "Continue" after a run stopped at its tool-step budget, and
 * "Continue in new chat" once the context is large (200k input tokens, then every further 50k).
 * The rules live in `core/continue-notices.ts`; this only renders them and calls the host's handlers.
 */
import { contextContinueLevel, latestInputTokens, toolTurnCapMessageId } from '../../core/continue-notices.js';
import type { ChatMessage } from '../../core/index.js';
import { useT } from '../hooks/context.js';
import type { ForkMessageHandler } from './ForkMessageButton.js';
import { useContinueNoticeDismissal } from './ContinueNotices.hooks.js';
import { Icon } from './Icon.js';

export interface ContinueNoticesProps {
  messages: readonly ChatMessage[];
  conversationId?: string | null | undefined;
  useDismissalHook?: typeof useContinueNoticeDismissal;
  /** Sends the "Continue" message through the pane's own send path. Absent: no Continue button. */
  onContinueRun?: (() => void) | undefined;
  /** The host's fork-from-message handler (the same one the per-message fork button uses). Absent: no new-chat notice. */
  onFork?: ForkMessageHandler | undefined;
  useTHook?: typeof useT;
}

function cappedRunContinuation({ messages, onContinueRun }: Pick<ContinueNoticesProps, 'messages' | 'onContinueRun'>) {
  return onContinueRun && toolTurnCapMessageId({ messages }) !== null ? onContinueRun : undefined;
}

/** Renders nothing when neither prompt applies. */
export function ContinueNotices({ messages, conversationId, onContinueRun, onFork, useTHook = useT,
  useDismissalHook = useContinueNoticeDismissal }: ContinueNoticesProps) {
  const t = useTHook();
  // A dismissed level stays hidden until the context grows to the next 50k step.
  const { dismissedLevel, dismiss } = useDismissalHook({ conversationId });
  const level = contextContinueLevel({ inputTokens: latestInputTokens({ messages }) });
  const lastMessageId = messages[messages.length - 1]?.id;
  const showNewChat = onFork !== undefined && lastMessageId !== undefined && level > dismissedLevel;
  const continueRun = cappedRunContinuation({ messages, onContinueRun });
  if (!showNewChat && !continueRun) return null;
  const why = t('Long chats get slower, cost more and are less accurate. A new chat starts fresh.');
  // Icons only, so the row fits a narrow dock: the tooltip and accessible name carry the words.
  const newChat = `${t('Continue in new chat')}. ${why}`;
  return (
    <div className="jini-chat-pane__notice jini-continue-notices" role="status">
      {continueRun ? (
        <button type="button" className="jini-continue-notices__btn" onClick={() => continueRun()}>{t('Continue')}</button>
      ) : null}
      {showNewChat ? (
        <>
          <span>{t('This chat is getting long.')}</span>
          <button type="button" className="jini-message-action-btn" title={newChat} aria-label={newChat}
            onClick={() => onFork({ messageId: lastMessageId })}><Icon name="split" /></button>
          <button type="button" className="jini-message-action-btn" title={t('Dismiss')} aria-label={t('Dismiss')}
            onClick={() => dismiss(level)}><Icon name="close" /></button>
        </>
      ) : null}
    </div>
  );
}
