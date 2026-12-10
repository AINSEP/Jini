/** Per-message "fork" control: start a new chat that remembers this one, from this message. */
import { useT } from '../hooks/context.js';
import { Icon } from './Icon.js';

/** A host-bound fork request. The row knows only its message; the host knows the conversation. */
export type ForkMessageHandler = (input: { messageId: string }) => void;

interface ForkMessageButtonProps {
  messageId: string;
  /** Absent means the host offers no fork: the button renders nothing. */
  onFork: ForkMessageHandler | undefined;
  useTHook?: typeof useT;
}

/**
 * Icon-only split-arrow button that sits beside Copy in a message's action row. It does no work
 * itself: the host opens the new chat (seeded with a summary and a link back), so a host that
 * passes no handler gets no button at all (it renders nothing, so rows need no branch of their own).
 * @param props.messageId - The message the new chat forks from.
 * @param props.onFork - The host's handler, already bound to the conversation.
 */
export function ForkMessageButton({ messageId, onFork, useTHook = useT }: ForkMessageButtonProps) {
  const t = useTHook();
  if (!onFork) return null;
  const label = t('Start a new chat that remembers this one');
  return (
    <button
      type="button"
      className="jini-message-action-btn"
      aria-label={label}
      title={label}
      onClick={() => onFork({ messageId })}
    >
      <Icon name="split" />
    </button>
  );
}
