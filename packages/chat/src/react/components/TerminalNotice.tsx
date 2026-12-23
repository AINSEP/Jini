import { terminalFailureParts } from '../../core/durable-projection.js';
import type { ChatMessage } from '../../core/messages.js';
import { useCopyToClipboard } from '../hooks/useCopyToClipboard.js';
import { useT } from '../hooks/context.js';

/** Why a turn ended: said once in words, with the technical text behind Copy details. */
export function TerminalNotice({ message, notice, useTHook = useT, useCopyToClipboardHook = useCopyToClipboard }: {
  message: ChatMessage; notice: string; useTHook?: typeof useT; useCopyToClipboardHook?: typeof useCopyToClipboard;
}) {
  const t = useTHook();
  const { copied, copy } = useCopyToClipboardHook();
  const failure = terminalFailureParts({ message });
  if (!failure) {
    return <div className={message.runStatus === 'failed' ? 'jini-message-error' : 'jini-chat-pane__notice'} role="status">{t(notice)}</div>;
  }
  const key = 'chat.toolCard.copyDetails';
  const label = t(key);
  const copyLabel = label === key || !label ? 'Copy details' : label;
  const reason = failure.code ? (failure.reason ?? t('This turn failed.')) : t(notice);
  return (
    <div className="jini-message-error" role="status">
      <span>{failure.code ? `${reason} (${failure.code})` : reason}</span>{' '}
      <button type="button" className="jini-op-copy-details" onClick={() => void copy(failure.details)}>{copied ? t('Copied') : copyLabel}</button>
    </div>
  );
}
