import type { ChatAttachment } from '../../core/index.js';
import { useT } from '../hooks/context.js';
import { AttachmentPreviewModal } from './AttachmentPreviewModal.js';
import { useAttachmentGallery, type AttachmentGalleryController } from './AttachmentGallery.hooks.js';
import { FolderChips } from './FolderChips.js';
import { Icon } from './Icon.js';
import type { MessageRowProps } from './MessageRow.js';
import { SentAttachmentButton } from './SentAttachment.js';

export interface PendingPrompt {
  id?: string;
  text: string;
  restored?: boolean;
  needsReattach?: string[];
  folders?: string[];
  attachments?: ChatAttachment[];
  onCancel: () => void;
  /** Optional so hosts using the original cancellation-only queue keep working. */
  onSendNow?: (() => void) | undefined;
  busy?: boolean | undefined;
  /** Send readiness only: removal must still be able to abort an input's uploads. */
  disabled?: boolean | undefined;
}

export interface QueuedUserMessageProps {
  prompt: PendingPrompt;
  /** The singular MessageList pendingPrompt API retains its status receipt and Cancel action. */
  legacyReceipt?: boolean | undefined;
  /** The singular MessageList pendingPrompt API announces the entire receipt and keeps Cancel. */
  legacyStatus?: boolean;
  renderAttachment?: MessageRowProps['renderAttachment'];
  useTHook?: typeof useT | undefined;
  useAttachmentGalleryHook?: typeof useAttachmentGallery | undefined;
}

interface QueuedMessageParts {
  prompt: PendingPrompt;
  legacyReceipt: boolean;
  legacyStatus: boolean;
  t: ReturnType<typeof useT>;
}

function renderQueuedMessageContent({ prompt, legacyReceipt, legacyStatus, t }: QueuedMessageParts) {
  return <div className="jini-message-content" role={legacyReceipt && !legacyStatus ? 'status' : undefined}>
    <span className="jini-message-queue-tag" role={legacyReceipt || legacyStatus ? undefined : 'status'}>{prompt.restored ? t('Restored — send manually') : t('Queued')}</span>
    <span>{prompt.text}</span>
    {!!prompt.needsReattach?.length && <span role="status">{t('Add again before sending')} — {prompt.needsReattach.join(', ')}</span>}
  </div>;
}

function renderQueuedMessageActions({ prompt, legacyReceipt, legacyStatus, t }: QueuedMessageParts) {
  const sendLabel = prompt.needsReattach?.length ? t('Send text only') : t('Send now');
  return <div className="jini-message-queue-actions">
    {(legacyReceipt || legacyStatus) && <button type="button" className="jini-message-queue-action jini-message-queue-action--text"
      title={t('Cancel queued message')} onClick={() => prompt.onCancel()}>{t('Cancel')}</button>}
    <button type="button" className="jini-message-queue-action" aria-label={sendLabel} title={sendLabel}
      disabled={prompt.disabled || prompt.busy || !prompt.onSendNow} onClick={prompt.onSendNow}>
      <Icon name="arrow-up" />
    </button>
    {/* Removal stays available during cancellation; the queue coordinator owns that race. */}
    <button type="button" className="jini-message-queue-action" aria-label={t('Remove queued message')}
      title={t('Remove queued message')} onClick={() => prompt.onCancel()}>
      <Icon name="close" />
    </button>
  </div>;
}

/** A local queue entry uses the sent user bubble without inventing a persisted message identity. */
export function QueuedUserMessage({ prompt, legacyReceipt = false, legacyStatus = false, renderAttachment, useTHook = useT,
  useAttachmentGalleryHook = useAttachmentGallery,
}: QueuedUserMessageProps, _options = {}) {
  const t = useTHook();
  const gallery = useAttachmentGalleryHook({ attachments: prompt.attachments ?? [] });
  const parts = { prompt, legacyReceipt, legacyStatus, t };
  return (
    <div className="jini-message jini-message-user jini-message-user--queued"
      role={legacyStatus ? 'status' : 'group'} aria-label={t('Queued user message')} aria-busy={prompt.busy === true}
      data-testid="chat-pane-queued" data-agent-element="chat-message-pending" data-agent-role="region"
      data-agent-label="A message queued to send once the current run finishes">
      <QueuedAttachments prompt={prompt} gallery={gallery} renderAttachment={renderAttachment} />
      {renderQueuedMessageContent(parts)}
      {renderQueuedMessageActions(parts)}
      {gallery.opened !== null && <AttachmentPreviewModal attachment={gallery.opened} onClose={gallery.close} navigation={gallery.navigation} />}
    </div>
  );
}

function QueuedAttachments({ prompt, gallery, renderAttachment }: {
  prompt: PendingPrompt; gallery: AttachmentGalleryController; renderAttachment: MessageRowProps['renderAttachment'];
}, _options = {}) {
  if (!prompt.attachments?.length && !prompt.folders?.length) return null;
  return <div className="jini-message-attachments">
    <FolderChips folders={prompt.folders} />
    {(prompt.attachments ?? []).map(attachment => <SentAttachmentButton key={attachment.path}
      attachment={attachment} onOpen={gallery.open} renderAttachment={renderAttachment} />)}
  </div>;
}
