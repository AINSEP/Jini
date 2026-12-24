/**
 * @module AttachmentTray
 *
 * Renders staged composer attachments as removable chips.
 *
 * The built-in chip shows a thumbnail for an image this browser staged (the same preview cache a
 * sent message's thumbnail reads) and opens the shared `AttachmentPreviewModal`, with previous/next
 * across the staged images - before sending, the operator can check which screenshots are going.
 */
import { useLayoutEffect, useRef } from 'react';
import { agentHandleProps, agentHandleSegment } from '@jini-ai/core/agent-handles';
import type { ChatAttachment } from '../../core/index.js';
import { useT } from '../hooks/context.js';
import { Icon } from './Icon.js';
import type { AttachmentTraySlot } from '../slots.js';
import { AttachmentPreviewModal } from './AttachmentPreviewModal.js';
import { useAttachmentGallery } from './AttachmentGallery.hooks.js';
import { isOpaqueAttachmentName } from './AttachmentGallery.rules.js';
import { useSentAttachmentThumbnail } from './SentAttachment.hooks.js';
import type { ObjectUrlPort } from './attachment-object-url.hooks.js';
import { formatAttachmentSize } from './attachment-size.js';

export type AttachmentTrayProps = AttachmentTraySlot & {
  agentHandle?: string | false | undefined;
  /** Blob-URL port for chip thumbnails; defaults to the platform's (see `SentAttachment.hooks.ts`). */
  objectUrls?: ObjectUrlPort | undefined;
  /** An upload is still running: shows a spinning placeholder chip after the staged ones. */
  uploading?: boolean | undefined;
};

/** Scroll only the tray when a file is staged, so the composer keeps keyboard focus. */
function useNewestAttachmentScroll({ attachments }: { attachments: readonly ChatAttachment[] }) {
  const tray = useRef<HTMLDivElement>(null);
  const previousPaths = useRef<ReadonlySet<string>>(new Set());
  useLayoutEffect(() => {
    const newest = attachments.at(-1);
    const added = newest && !previousPaths.current.has(newest.path);
    previousPaths.current = new Set(attachments.map(attachment => attachment.path));
    const node = tray.current;
    if (added && node && node.scrollHeight > node.clientHeight) node.scrollTop = node.scrollHeight;
  }, [attachments]);
  return tray;
}

/** Hooks AttachmentTray calls; defaults to the real ones, a test hands in fakes. */
const defaultAttachmentTrayHooks = { useT, useAttachmentGallery, useNewestAttachmentScroll };
type AttachmentTrayHooks = Omit<typeof defaultAttachmentTrayHooks, 'useNewestAttachmentScroll'> & {
  useNewestAttachmentScroll?: typeof useNewestAttachmentScroll;
};

export function AttachmentTray({ agentHandle, attachments, onRemove, objectUrls, uploading = false, hooks = defaultAttachmentTrayHooks }: AttachmentTrayProps & { hooks?: AttachmentTrayHooks | undefined }) {
  const base = agentHandle || undefined;
  const t = hooks.useT();
  const gallery = hooks.useAttachmentGallery({ attachments });
  const { useNewestAttachmentScroll: useScroll = useNewestAttachmentScroll } = hooks;
  const tray = useScroll({ attachments });
  if (attachments.length === 0 && !uploading) return null;
  return (
    <div ref={tray} className="jini-attachment-tray" data-testid="composer-attachment-tray">
      {attachments.map((a) => (
        <div
          key={a.path}
          className="jini-attachment-chip"
          data-testid="attachment-chip"
          data-attachment-kind={a.kind}
          data-attachment-name={a.name}
        >
          <DefaultAttachmentChip base={base} attachment={a} onOpen={gallery.open} objectUrls={objectUrls} />
          <button {...agentHandleProps({}, { base, action: `remove-${agentHandleSegment({ value: a.path })}`, role: 'button', label: t('Remove {name}', { name: a.name }) })} type="button" className="jini-attachment-remove" onClick={() => onRemove(a.path)} title={t('Remove {name}', { name: a.name })} aria-label={t('Remove {name}', { name: a.name })}>
            <Icon name="close" size={12} />
          </button>
        </div>
      ))}
      {uploading ? (
        <div className="jini-attachment-chip jini-is-uploading" data-testid="attachment-uploading-chip">
          <span className="jini-attachment-chip-icon"><Icon name="spinner" size={15} /></span>
          <span className="jini-attachment-chip-copy">
            <span className="jini-attachment-chip-name">{t('Uploading…')}</span>
          </span>
        </div>
      ) : null}
      {gallery.opened ? (
        <AttachmentPreviewModal attachment={gallery.opened} onClose={gallery.close} navigation={gallery.navigation} />
      ) : null}
    </div>
  );
}

/** Hooks DefaultAttachmentChip calls; defaults to the real ones, a test hands in fakes. */
const defaultDefaultAttachmentChipHooks = { useT, useSentAttachmentThumbnail };
type DefaultAttachmentChipHooks = typeof defaultDefaultAttachmentChipHooks;

function DefaultAttachmentChip({ base, attachment, onOpen, objectUrls, hooks = defaultDefaultAttachmentChipHooks }: {
  base: string | undefined;
  attachment: ChatAttachment;
  onOpen: (attachment: ChatAttachment) => void;
  objectUrls: ObjectUrlPort | undefined;
} & { hooks?: DefaultAttachmentChipHooks | undefined }) {
  const t = hooks.useT();
  const { thumbnailUrl, onThumbnailError } = hooks.useSentAttachmentThumbnail(
    { attachment },
    objectUrls === undefined ? {} : { objectUrls },
  );
  const size = formatAttachmentSize({ size: attachment.size });
  const label = thumbnailUrl && isOpaqueAttachmentName({ name: attachment.name }) ? t('Image') : attachment.name;
  return (
    <button
      type="button"
      {...agentHandleProps({}, { base, action: `open-${agentHandleSegment({ value: attachment.path })}`, role: 'button', label: t('Open {name}', { name: attachment.name }) })}
      className="jini-attachment-chip-body"
      onClick={() => onOpen(attachment)}
      title={t('Open {name}', { name: attachment.name })}
      aria-label={t('Open {name}', { name: attachment.name })}
    >
      {thumbnailUrl ? (
        <img className="jini-attachment-chip-thumb" src={thumbnailUrl} alt="" onError={onThumbnailError} />
      ) : (
        <span className={`jini-attachment-chip-icon is-${attachment.kind}`}>
          <Icon name={attachment.kind === 'image' ? 'image' : 'file'} size={15} />
        </span>
      )}
      <span className="jini-attachment-chip-copy">
        <span className="jini-attachment-chip-name">{label}</span>
        {size ? <small className="jini-attachment-chip-size">{size}</small> : null}
      </span>
    </button>
  );
}
