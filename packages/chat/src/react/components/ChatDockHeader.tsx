import type { ReactNode } from 'react';
import { useT } from '../hooks/context.js';
import { Icon, type IconName } from './Icon.js';

export interface ChatDockHeaderProps {
  /** Additional layout class for a host that anchors popovers to this row. */
  className?: string;
  /** Usually a `ConversationTitle` or plain text. */
  title?: ReactNode;
  /** Each button shows only when its handler is given. */
  onNewChat?: (() => void) | undefined;
  onExpand?: (() => void) | undefined;
  onClose?: (() => void) | undefined;
  /** Turns the Expand button into its pressed "Collapse" state. */
  expanded?: boolean;
  /** Host controls placed before the built-in buttons. */
  children?: ReactNode;
  useTHook?: typeof useT;
}

/** A small title bar for a docked chat: title, New thread, Expand and Close. Holds no state.
 * @example <ChatPane header={<ChatDockHeader title="Assistant" onNewChat={reset} onClose={close} />} />
 */
export function ChatDockHeader({ className, title, onNewChat, onExpand, onClose, expanded, children, useTHook = useT }: ChatDockHeaderProps) {
  const t = useTHook();
  return (
    <header className={className ? `jini-chat-dock-header ${className}` : 'jini-chat-dock-header'}>
      <div className="jini-chat-dock-header__title">{title}</div>
      {children}
      {onNewChat ? <DockButton icon="plus" label={t('New thread')} onClick={onNewChat} /> : null}
      {onExpand ? (
        <DockButton icon={expanded ? 'collapse' : 'expand'}
          label={expanded ? t('Collapse') : t('Expand')} onClick={onExpand} />
      ) : null}
      {onClose ? <DockButton icon="close" label={t('Close')} onClick={onClose} /> : null}
    </header>
  );
}

function DockButton({ icon, label, onClick }: { icon: IconName; label: string; onClick: () => void }) {
  return (
    <button type="button" className="jini-chat-dock-header__button" aria-label={label} title={label} onClick={onClick}>
      <Icon name={icon} size={18} />
    </button>
  );
}
