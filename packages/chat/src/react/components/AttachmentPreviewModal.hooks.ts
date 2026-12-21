import { closeLightboxDialog, openLightboxDialog } from './dialog-lifecycle.js';
/**
 * @file `AttachmentPreviewModal`'s open/close, focus-management, and content-derivation state,
 * split out of the component per this package's own hooks-file convention (mirrors
 * `packages/admin/src/react/components/ConfirmDialog/ConfirmDialog.hooks.tsx` and
 * `usePreviewModalShell.ts`).
 *
 * **Dialog lifecycle.** Native `<dialog>` + `showModal()`, the same primitive already used one file
 * over in `Markdown.tsx`'s `TableBlock` for its wide-table pop-out (`openTableDialog`/
 * `closeTableDialog`) — reused here rather than a third hand-rolled overlay. That gives Tab-cycling
 * focus containment for free from the browser; this hook only adds the two things `TableBlock`
 * does not need: an explicit focus-restore-to-opener (native `close()` does return focus in a real
 * browser, but jsdom's `showModal`/`close` are both unimplemented — see the guard below — so a test
 * asserting the restore has nothing to observe without doing it by hand, the same reason
 * `ConfirmDialog.hooks.tsx` does it explicitly rather than trusting the platform), and the
 * image/text/unsupported content derivation an attachment preview needs that a table pop-out does
 * not.
 *
 * **Why content can be missing entirely.** `attachment-preview-cache.ts` only ever holds bytes this
 * browser itself staged for upload, in this page session (see that module's doc for why the server
 * cannot hand them back). A cache miss - a reload, a different session, the eviction cap - degrades
 * to the honest "unsupported" status rather than a broken image or an empty text pane.
 *
 * **Why image-ness is not decided by `attachment.kind` alone.** `@jini-ai/http-kit`'s
 * `detectAttachmentKind` (`attachments.ts`) now sniffs PNG/JPEG/GIF/WEBP/AVIF signatures - AVIF was
 * added specifically for the bug that motivated this task, brand-checked against the same ISO-BMFF
 * `ftyp` box `@jini-ai/cms`'s media sniffer uses, so a real `.avif` upload now carries `kind:
 * 'image'` from the server. This module's extension fallback stays anyway, for two reasons that are
 * still true even with AVIF fixed: BMP/ICO/SVG are in `IMAGE_PREVIEW_EXTENSIONS` but are not sniffed
 * server-side at all (no `hasBmpSignature`/etc. exists), so `kind` alone would still misclassify
 * those as `'file'`; and gating on `kind` would make ANY future sniffer gap fail the same way this
 * one did, whereas the extension guess plus the `<img>`'s own `onError` (wired by the component) is
 * self-correcting - if the browser cannot actually decode what got attempted, `imageFailed` flips
 * this back to a text/unsupported status rather than showing a broken-image icon or trusting a wrong
 * guess. The two checks cannot disagree in a way that matters: `looksLikeImageAttachment` is an OR,
 * so a server `kind: 'image'` is decisive on its own, and the extension guess is only ever a
 * fallback that `onError` can retract - never a second, competing source of truth for a format the
 * server already classified.
 */
import { useEffect, useState, type KeyboardEvent, type MouseEvent, type RefCallback, type SyntheticEvent } from 'react';
import type { ChatAttachment } from '../../core/index.js';
import { getAttachmentPreviewSource } from '../hooks/attachment-preview-cache.js';
import { formatAttachmentSize } from './attachment-size.js';
import { platformObjectUrls, useAttachmentObjectUrl } from './attachment-object-url.hooks.js';
import type { AttachmentPreviewNavigation } from './AttachmentGallery.hooks.js';

export type AttachmentPreviewStatus = 'image' | 'text' | 'unsupported';

/** Extensions attempted as an `<img>` even when `attachment.kind` says otherwise — see module doc. */
const IMAGE_PREVIEW_EXTENSIONS: ReadonlySet<string> = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'bmp', 'ico', 'svg']);

/** Extensions shown in a scrollable monospace pane. Deliberately narrow — see task scope: "txt, md, json, csv, and similar", not every source-code language. */
const TEXT_PREVIEW_EXTENSIONS: ReadonlySet<string> = new Set(['txt', 'md', 'markdown', 'json', 'csv', 'tsv', 'log', 'yaml', 'yml', 'xml']);

/** Hard cap on rendered text-preview characters, so a large attached log/CSV cannot hang the tab painting one giant `<pre>`. */
const MAX_TEXT_PREVIEW_CHARS = 200_000;

function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot === -1 ? '' : name.slice(dot + 1).toLowerCase();
}

/** Exported for the component's own render branch, which needs the same answer without re-deriving it from `status`. */
export function looksLikeImageAttachment({ attachment }: { attachment: Pick<ChatAttachment, 'kind' | 'name'> }): boolean {
  return attachment.kind === 'image' || IMAGE_PREVIEW_EXTENSIONS.has(extensionOf(attachment.name));
}

/** The image step an arrow key asks for in the preview (`-1`/`1`), or `0` for any other key. */
export function galleryStepForKey({ key }: { key: string }): number {
  if (key === 'ArrowLeft') return -1;
  if (key === 'ArrowRight') return 1;
  return 0;
}

function looksLikeTextAttachment(name: string): boolean {
  return TEXT_PREVIEW_EXTENSIONS.has(extensionOf(name));
}

/**
 * Reads `file` as text via `FileReader`, not the newer `Blob.prototype.text()` promise API: both
 * are supported in every real evergreen browser, but jsdom (this package's test environment,
 * verified directly - `File`/`Blob` here has no `.text`/`.arrayBuffer` at all) implements
 * `FileReader.readAsText` while leaving `.text()` unimplemented. Choosing the form the test
 * environment can actually exercise avoids a test-only monkeypatch of a browser primitive whose
 * production behavior isn't in question - only its jsdom coverage was.
 */
export function readFileAsText(
  { file }: { file: File },
  { createReader = () => new FileReader() }: { createReader?: () => FileReader } = {},
): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = createReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read attachment as text'));
    reader.readAsText(file);
  });
}

/**
 * Opens `dialog` as a modal and returns the matching close, which also restores focus to whatever
 * was focused when it opened — see this module's doc on why the restore is explicit rather than left
 * to the browser's own (jsdom-absent) default.
 */
function openModalDialog(dialog: HTMLDialogElement): () => void {
  const trigger = document.activeElement;
  openLightboxDialog(dialog);
  return () => {
    closeLightboxDialog(dialog);
    if (trigger instanceof HTMLElement) trigger.focus();
  };
}

/**
 * The `<dialog>`'s callback ref: open on attach, close + restore focus on detach. A callback ref
 * rather than an effect reading a ref object, so the element is always in hand — there is no
 * "not attached" case to guard. React 18 and 19 both call it with the element on mount and `null`
 * on unmount, and attach always precedes detach, so `close` is set by the time it is called.
 */
function createDialogRef(): (dialog: HTMLDialogElement | null) => void {
  let close: () => void;
  return (dialog) => {
    if (dialog) close = openModalDialog(dialog);
    else close();
  };
}

export interface AttachmentTextPreview {
  content: string;
  truncated: boolean;
}

export interface AttachmentPreviewController {
  dialogRef: RefCallback<HTMLDialogElement>;
  status: AttachmentPreviewStatus;
  imageUrl: string | undefined;
  onImageError: () => void;
  textLoading: boolean;
  text: AttachmentTextPreview | undefined;
  sizeLabel: string | null;
  handleNativeCancel: (event: SyntheticEvent<HTMLDialogElement>) => void;
  handleBackdropClick: (event: MouseEvent<HTMLDialogElement>) => void;
  /** ←/→ step through `navigation`'s images; a no-op without it. */
  handleKeyDown: (event: KeyboardEvent<HTMLDialogElement>) => void;
}

function useAttachmentTextPreviewEffect({ attemptText, cachedFile, readText, setText, setTextLoading }: {
  attemptText: boolean;
  cachedFile: File | undefined;
  readText: (required: { file: File }) => Promise<string>;
  setText: (text: AttachmentTextPreview | undefined) => void;
  setTextLoading: (loading: boolean) => void;
}): void {
  useEffect(() => {
    if (!attemptText || !cachedFile) {
      setText(undefined);
      return undefined;
    }
    let canceled = false;
    setTextLoading(true);
    readText({ file: cachedFile })
      .then((full) => {
        if (canceled) return;
        const truncated = full.length > MAX_TEXT_PREVIEW_CHARS;
        setText({ content: truncated ? full.slice(0, MAX_TEXT_PREVIEW_CHARS) : full, truncated });
      })
      .catch(() => {
        // A file this extension-list called "text-ish" that fails to decode as text falls back to
        // the honest unsupported view via `text` staying `undefined`, rather than showing garbage.
        if (!canceled) setText(undefined);
      })
      .finally(() => {
        if (!canceled) setTextLoading(false);
      });
    return () => {
      canceled = true;
    };
  }, [attemptText, cachedFile, readText, setText, setTextLoading]);
}

function attachmentPreviewHandlers({ onClose, navigation }: { onClose: () => void; navigation: AttachmentPreviewNavigation | undefined }) {
  function handleNativeCancel(event: SyntheticEvent<HTMLDialogElement>): void {
    // Always prevented, same reasoning as `ConfirmDialog.hooks.tsx`: the effect above is the single
    // source of truth for open/closed, so Escape still closes — it just does so through `onClose`
    // (which unmounts this controller) rather than letting the browser desync from React state.
    event.preventDefault();
    onClose();
  }

  function handleBackdropClick(event: MouseEvent<HTMLDialogElement>): void {
    // A `<dialog>` element's own box is sized to its content; a click landing on the `<dialog>`
    // element itself (rather than a descendant) is a click on the backdrop area outside that box.
    // The handler is bound on the `<dialog>`, so `currentTarget` is that element.
    if (event.target === event.currentTarget) onClose();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDialogElement>): void {
    const step = navigation ? galleryStepForKey({ key: event.key }) : 0;
    if (step === 0 || !navigation) return;
    event.preventDefault();
    if (step < 0) navigation.onPrevious();
    else navigation.onNext();
  }

  return { handleNativeCancel, handleBackdropClick, handleKeyDown };
}

function attachmentPreviewStatus({ attemptImage, attemptText }: { attemptImage: boolean; attemptText: boolean }): AttachmentPreviewStatus {
  if (attemptImage) return 'image';
  return attemptText ? 'text' : 'unsupported';
}

/**
 * Drives one `AttachmentPreviewModal` instance for `attachment`. The caller conditionally mounts
 * this (one open attachment at a time per `MessageRow`), so mount = open and unmount = close; there
 * is no `open` boolean to track separately.
 * @complexity Time/space: O(1) plus O(n) in the cached file's byte length for the one-time text
 * read on mount (bounded in practice by the upload route's own 20 MB per-attachment cap, and by
 * {@link MAX_TEXT_PREVIEW_CHARS} for what actually renders).
 */
export function useAttachmentPreviewModal(
  { attachment, onClose, navigation }: { attachment: ChatAttachment; onClose: () => void; navigation?: AttachmentPreviewNavigation | undefined },
  { readText = readFileAsText }: { readText?: (required: { file: File }) => Promise<string> } = {},
): AttachmentPreviewController {
  // Lazy state, not `useCallback`: a new ref identity would make React detach and re-attach it,
  // closing and reopening the dialog. The caller mounts a fresh instance per opened attachment (never
  // reuses one instance across two different open attachments), so there is no "attachment changed
  // while still open" transition for the ref to react to. Previous/next is the one exception: it swaps
  // `attachment` under the same open dialog, keeping focus on the button pressed, so the failure flag
  // below is keyed by path rather than a boolean that would carry over to the next image.
  const [dialogRef] = useState(createDialogRef);
  const [failedImagePath, setFailedImagePath] = useState<string | null>(null);
  const imageFailed = failedImagePath === attachment.path;
  const [text, setText] = useState<AttachmentTextPreview | undefined>(undefined);
  // A cached text file starts loading before the read effect runs.
  const [textLoading, setTextLoading] = useState(true);

  const cachedFile = getAttachmentPreviewSource({ path: attachment.path });
  const objectUrls = platformObjectUrls();
  const attemptImage =
    !imageFailed && cachedFile !== undefined && looksLikeImageAttachment({ attachment }) && objectUrls !== undefined;
  const imageUrl = useAttachmentObjectUrl({ source: attemptImage ? cachedFile : undefined, objectUrls });
  const attemptText = !attemptImage && cachedFile !== undefined && looksLikeTextAttachment(attachment.name);
  const status = attachmentPreviewStatus({ attemptImage, attemptText });

  useAttachmentTextPreviewEffect({ attemptText, cachedFile, readText, setText, setTextLoading });
  const { handleNativeCancel, handleBackdropClick, handleKeyDown } = attachmentPreviewHandlers({ onClose, navigation });

  return {
    dialogRef,
    status,
    imageUrl,
    onImageError: () => setFailedImagePath(attachment.path),
    textLoading: attemptText && textLoading,
    text,
    sizeLabel: formatAttachmentSize({ size: attachment.size }),
    handleNativeCancel,
    handleBackdropClick,
    handleKeyDown,
  };
}
