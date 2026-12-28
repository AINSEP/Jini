import { savedWorkBeforeTerminal, terminalFailureParts } from '../../core/durable-projection.js';
import type { ChatMessage } from '../../core/messages.js';
import { useCopyToClipboard } from '../hooks/useCopyToClipboard.js';
import { useT } from '../hooks/context.js';

function failureHeading({ failure, notice, t }: {
  failure: NonNullable<ReturnType<typeof terminalFailureParts>>; notice: string; t: ReturnType<typeof useT>;
}): string {
  const reason = failure.reason ?? (failure.code ? 'This turn failed.' : notice);
  const visible = t(reason) || reason;
  return failure.code ? `${visible} (${failure.code})` : visible;
}

function savedWorkNotice(message: ChatMessage, t: ReturnType<typeof useT>) {
  // The explicit terminal receipt already includes the saved-work message in the heading.
  const hasReceipt = message.events?.some(event => event.kind === 'status' && event.code === 'run_terminal_work_saved');
  return !hasReceipt && savedWorkBeforeTerminal({ message })
    ? <div className="jini-chat-pane__notice">{t('Changes made before this were saved.')}</div> : null;
}

/** Why a turn ended: said once in words, with the technical text behind Copy details. */
export function TerminalNotice({ message, notice, useTHook = useT, useCopyToClipboardHook = useCopyToClipboard }: {
  message: ChatMessage; notice: string; useTHook?: typeof useT; useCopyToClipboardHook?: typeof useCopyToClipboard;
}) {
  const t = useTHook();
  const { copied, copy } = useCopyToClipboardHook();
  const failure = terminalFailureParts({ message });
  const saved = savedWorkNotice(message, t);
  if (!failure) {
    return <><div className={message.runStatus === 'failed' ? 'jini-message-error' : 'jini-chat-pane__notice'} role="status">{t(notice) || notice}</div>{saved}</>;
  }
  const key = 'chat.toolCard.copyDetails';
  const label = t(key);
  const copyLabel = label === key || !label ? 'Copy details' : label;
  return (
    <><div className="jini-message-error" role="status">
      <span>{failureHeading({ failure, notice, t })}</span>{' '}
      <button type="button" className="jini-op-copy-details" onClick={() => void copy(failure.details)}>{copied ? t('Copied') : copyLabel}</button>
    </div>{saved}</>
  );
}
