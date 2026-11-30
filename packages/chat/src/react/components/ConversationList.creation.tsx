import type { ConversationListItem, ConversationListProps } from './ConversationList.js';
import { Icon } from './Icon.js';

type ConversationKind = NonNullable<ConversationListItem['kind']>;

function kindLabel({ kind }: { kind: ConversationKind }): string {
  return kind === 'desktop' ? 'Desktop chat' : 'Site chat';
}

function KindCreationButton({ kind, disabled, onCreate, t }: {
  kind: ConversationKind; disabled: boolean; onCreate: (required: { kind: ConversationKind }) => void;
  t: (key: string) => string;
}) {
  const label = t(kind === 'desktop' ? 'New desktop chat' : 'New site chat');
  return <button type="button" className="jini-conv-new" disabled={disabled}
    aria-label={label} title={label} data-testid={`conversation-new-${kind}`} onClick={() => onCreate({ kind })}>
    <Icon name="plus" size={12} />
    <Icon name={kind === 'desktop' ? 'monitor' : 'globe'} size={12}
      data-conversation-icon={kind === 'desktop' ? 'monitor' : 'globe'} />
  </button>;
}

/** Keep the host's existing neutral button styling; both destinations use the same creation gate. */
export function ConversationCreationButtons({ actions, disabled, onCreate, onCreateKind, t }: {
  actions: ConversationListProps['creationActions']; disabled: boolean; onCreate: () => void;
  onCreateKind: (required: { kind: ConversationKind }) => void; t: (key: string) => string;
}) {
  // `disabled` alone guards clicks: disabled native buttons never dispatch their click handler.
  if (!actions) return <button type="button" className="jini-conv-new" disabled={disabled}
    data-testid="conversation-new" onClick={onCreate}>
    <Icon name="plus" size={12} /><span>{t('New')}</span>
  </button>;
  return <>
    <KindCreationButton kind="desktop" disabled={disabled || Boolean(actions.desktop.disabled)} onCreate={onCreateKind} t={t} />
    <KindCreationButton kind="site" disabled={disabled || Boolean(actions.site.disabled)} onCreate={onCreateKind} t={t} />
  </>;
}

/** Missing kind means an older host, not evidence that a conversation belongs to the current site. */
export function ConversationKindIcon({ kind, t }: { kind: ConversationListItem['kind']; t: (key: string) => string }) {
  if (!kind) return null;
  const label = t(kindLabel({ kind }));
  const icon = kind === 'desktop' ? 'monitor' : 'globe';
  return <span className="jini-conv-item-kind" role="img" aria-label={label} title={label}>
    <Icon name={icon} size={12} data-conversation-icon={icon} />
  </span>;
}
