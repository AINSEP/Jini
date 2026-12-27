/**
 * @module AttachmentPreviewModal
 *
 * The "can we see it again" modal `MessageRow.tsx`'s attachment chip opens: an image scaled to fit,
 * a scrollable monospace pane for a text-ish file, or - honestly, never a faked preview - the
 * filename/type/size for anything else. All state/effects live in `useAttachmentPreviewModal`; this
 * is the presentational shell, native-`<dialog>`-based like `Markdown.tsx`'s `TableBlock` pop-out.
 * With `navigation` (more than one image in the message or the composer's staged set) a footer adds
 * previous/next side by side in the bottom-right corner, plus ←/→ on the dialog.
 * Delimited attachments open as tables when their cached text contains complete records.
 * Text and tables get a wider dialog; images and the metadata card keep the narrow one.
 */
import { useT } from '../hooks/context.js';
import { Icon } from './Icon.js';
import type { ChatAttachment } from '../../core/index.js';
import { looksLikeImageAttachment, useAttachmentPreviewModal, type AttachmentPreviewController, type AttachmentTextPreview } from './AttachmentPreviewModal.hooks.js';
import { readAttachmentTable } from './attachment-table-preview.js';
import type { AttachmentPreviewNavigation } from './AttachmentGallery.hooks.js';

interface AttachmentPreviewModalProps {
  attachment: ChatAttachment;
  onClose: () => void;
  /** Previous/next over the surrounding images; omitted for a lone attachment. */
  navigation?: AttachmentPreviewNavigation | undefined;
}

/** Hooks AttachmentPreviewModal calls; defaults to the real ones, a test hands in fakes. */
export const defaultAttachmentPreviewModalHooks = { useT, useAttachmentPreviewModal };
type AttachmentPreviewModalHooks = typeof defaultAttachmentPreviewModalHooks;

export function AttachmentPreviewModal({ attachment, onClose, navigation, hooks = defaultAttachmentPreviewModalHooks }: AttachmentPreviewModalProps & { hooks?: AttachmentPreviewModalHooks | undefined }) {
  const t = hooks.useT();
  const c = hooks.useAttachmentPreviewModal({ attachment: attachment, onClose: onClose, navigation });
  // Wide while loading too, so the dialog does not resize once the text arrives.
  const wide = c.status === 'text' && (c.textLoading || Boolean(c.text));

  return (
    <dialog
      ref={c.dialogRef}
      className={`jini-attachment-preview-dialog${navigation ? ' has-nav' : ''}${wide ? ' is-wide' : ''}`}
      role="dialog"
      aria-modal="true"
      aria-label={t('{name} preview', { name: attachment.name })}
      onCancel={c.handleNativeCancel}
      onClick={c.handleBackdropClick}
      onKeyDown={c.handleKeyDown}
    >
      <div className="jini-attachment-preview-header">
        <span className="jini-attachment-preview-name" title={attachment.name}>
          {attachment.name}
        </span>
        <button
          type="button"
          className="jini-attachment-preview-close"
          onClick={onClose}
          title={t('Close')}
          aria-label={t('Close')}
        >
          <Icon name="close" size={16} />
        </button>
      </div>
      <div className="jini-attachment-preview-body">
        <AttachmentPreviewBody attachment={attachment} preview={c} />
      </div>
      {navigation ? <AttachmentPreviewNav navigation={navigation} /> : null}
    </dialog>
  );
}

interface AttachmentPreviewBodyProps {
  attachment: ChatAttachment;
  preview: AttachmentPreviewController;
  useTHook?: typeof useT;
}

/** The image, the text pane, or - for anything else - the filename/type/size card. */
function AttachmentPreviewBody({ attachment, preview, useTHook = useT }: AttachmentPreviewBodyProps) {
  const t = useTHook();
  if (preview.status === 'image' && preview.imageUrl) {
    return (
      <img
        src={preview.imageUrl}
        alt={attachment.name}
        className="jini-attachment-preview-image"
        onError={preview.onImageError}
      />
    );
  }
  // The text status means a cached file was eligible for reading, even if the read failed.
  if (preview.status === 'text' && preview.textLoading) {
    return <div className="jini-attachment-preview-loading" role="status">{t('Loading…')}</div>;
  }
  if (preview.status === 'text' && preview.text) {
    if (preview.text.content === '') {
      return <p role="status">{t('This file is empty.')}</p>;
    }
    return <AttachmentTextPane name={attachment.name} text={preview.text} />;
  }
  return <AttachmentMetaCard attachment={attachment} sizeLabel={preview.sizeLabel} readFailed={preview.status === 'text'} />;
}

function AttachmentTextPane({ name, text, useTHook = useT }: {
  name: string; text: AttachmentTextPreview; useTHook?: typeof useT;
}) {
  const t = useTHook();
  const table = readAttachmentTable(name, text);
  const note = attachmentTruncationNote(t, text.truncated, table);
  // Line-oriented files read wrong when wrapped: one line stays one row.
  const noWrap = /\.(csv|tsv|log)$/i.test(name);
  return (
    <div className="jini-attachment-preview-text-pane">
      {table?.kind === 'malformed' && (
        <div className="jini-attachment-preview-error">{t('The table contains malformed quoted fields. Showing plain text.')}</div>
      )}
      {table?.kind === 'wide-header' && (
        <div className="jini-attachment-preview-error">{t('The table header has too many columns to preview. Showing plain text.')}</div>
      )}
      {note && <div className="jini-attachment-preview-truncated">{note}</div>}
      {table?.kind === 'table'
        ? <AttachmentTable name={name} label={t('Scrollable table preview')} header={table.header} rows={table.rows} />
        : (
          <pre
            className={`jini-attachment-preview-text${noWrap ? ' is-nowrap' : ''}`}
            role="region"
            aria-label={t('Scrollable text preview')}
            tabIndex={0}
          >
            {text.content}
          </pre>
        )}
    </div>
  );
}

function attachmentTruncationNote(
  t: ReturnType<typeof useT>,
  textTruncated: boolean,
  table: ReturnType<typeof readAttachmentTable>,
): string | undefined {
  // Prefer the displayed row count when a table hit its row or cell limit before the text cap.
  if (table?.kind === 'table' && table.limited) {
    return t('Preview truncated — showing the first {count} data rows.', { count: table.rows.length });
  }
  return textTruncated ? t('Preview truncated — this file is larger than the preview limit.') : undefined;
}

function AttachmentTable({ name, label, header, rows }: { name: string; label: string; header: string[]; rows: string[][] }) {
  return (
    <div className="jini-attachment-preview-table-scroll" role="region" aria-label={label} tabIndex={0}>
      <table aria-label={name}>
        <thead><tr>{header.map((cell, index) => <th key={index} scope="col">{cell}</th>)}</tr></thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={index}>{row.map((cell, column) => <td key={column}>{cell}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function AttachmentMetaCard({ attachment, sizeLabel, readFailed, useTHook = useT }: {
  attachment: ChatAttachment;
  sizeLabel: AttachmentPreviewController['sizeLabel'];
  readFailed: boolean;
  useTHook?: typeof useT;
}) {
  const t = useTHook();
  return (
    <div className="jini-attachment-preview-meta">
      <div className="jini-attachment-preview-meta-row">
        <span className="jini-attachment-preview-meta-label">{t('Name')}</span>
        <span>{attachment.name}</span>
      </div>
      <div className="jini-attachment-preview-meta-row">
        <span className="jini-attachment-preview-meta-label">{t('Type')}</span>
        <span>{looksLikeImageAttachment({ attachment: attachment }) ? t('Image') : t('File')}</span>
      </div>
      {sizeLabel ? (
        <div className="jini-attachment-preview-meta-row">
          <span className="jini-attachment-preview-meta-label">{t('Size')}</span>
          <span>{sizeLabel}</span>
        </div>
      ) : null}
      <div className="jini-attachment-preview-meta-note" role={readFailed ? 'status' : undefined}>
        {readFailed ? t('The attachment could not be read as text.') : t('A preview is not available for this file.')}
      </div>
    </div>
  );
}

/** Previous/next side by side in the bottom-right corner, with the "2 / 5" position before them. */
function AttachmentPreviewNav({ navigation, useTHook = useT }: { navigation: AttachmentPreviewNavigation } & { useTHook?: typeof useT }) {
  const t = useTHook();
  return (
    <div className="jini-attachment-preview-nav">
      <span className="jini-attachment-preview-count" aria-live="polite">
        {t('{index} / {count}', { index: navigation.index + 1, count: navigation.count })}
      </span>
      <button
        type="button"
        className="jini-attachment-preview-step"
        onClick={navigation.onPrevious}
        title={t('Previous image')}
        aria-label={t('Previous image')}
      >
        <Icon name="chevron-left" size={18} />
      </button>
      <button
        type="button"
        className="jini-attachment-preview-step"
        onClick={navigation.onNext}
        title={t('Next image')}
        aria-label={t('Next image')}
      >
        <Icon name="chevron-right" size={18} />
      </button>
    </div>
  );
}
