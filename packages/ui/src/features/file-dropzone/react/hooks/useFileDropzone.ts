import { useCallback, useEffect, useRef, type ChangeEvent, type DragEvent, type RefObject } from 'react';
import { useFileDropTarget } from '../../../../browser/useFileDropTarget.js';
import { filesFromClipboardData, shouldIgnoreClipboardFilePaste } from '../../../../utils/file-transfer.js';

export interface UseFileDropzoneParams {
  /** Resolved files ready to stage — always the fully directory-expanded flat list, whether they arrived via drag/drop, click-to-browse, or paste. */
  onFiles: (files: File[]) => void;
  /** Fires on a native click on the zone. Drag/drop and paste don't trigger it. */
  onZoneClick?: (() => void) | undefined;
  /** Surfaces a read error (e.g. a dropped folder failed to enumerate), or clears it (`null`) right before a successful staging. */
  onError?: ((message: string | null) => void) | undefined;
  /** Listens for a page-wide clipboard paste (ignoring one that lands on a text-entry target) and stages any pasted files directly. */
  enablePaste?: boolean | undefined;
}

export interface UseFileDropzoneResult {
  inputRef: RefObject<HTMLInputElement | null>;
  dragOver: boolean;
  dropReadError: string | null;
  openPicker: () => void;
  onZoneDragEnter: (event: DragEvent<Element>) => void;
  onZoneDragOver: (event: DragEvent<Element>) => void;
  onZoneDragLeave: (event: DragEvent<Element>) => void;
  onZoneDrop: (event: DragEvent<Element>) => void;
  onInputChange: (event: ChangeEvent<HTMLInputElement>) => void;
  onInputClick: () => void;
}

/** Stages files pasted from the clipboard anywhere outside an editable target. */
function useClipboardFilePaste({ enablePaste, stageFiles }: { enablePaste: boolean; stageFiles: (files: File[]) => void }, _options = {}) {
  useEffect(() => {
    if (!enablePaste) return undefined;
    function onPaste(event: ClipboardEvent) {
      if (shouldIgnoreClipboardFilePaste({ target: event.target }) || shouldIgnoreClipboardFilePaste({ target: document.activeElement })) {
        return;
      }
      const pasted = filesFromClipboardData({ clipboardData: event.clipboardData });
      if (pasted.length === 0) return;
      event.preventDefault();
      stageFiles(pasted);
    }
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [enablePaste, stageFiles]);
}

/** Latest-callback refs plus the stable `stageFiles` that clears the error and hands files to the host. */
function useFileStaging({ onFiles, onError }: Pick<UseFileDropzoneParams, 'onFiles' | 'onError'>, _options = {}) {
  const onFilesRef = useRef(onFiles);
  onFilesRef.current = onFiles;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  // Picker, drop and paste handlers guard empty selections before staging.
  const stageFiles = useCallback((nextFiles: File[]) => {
    onErrorRef.current?.(null);
    onFilesRef.current(nextFiles);
  }, []);
  return { stageFiles, onErrorRef };
}

/** Directory-aware drop, native picker and optional clipboard staging. */
export function useFileDropzone({
  onFiles, onZoneClick, onError, enablePaste = false,
}: UseFileDropzoneParams): UseFileDropzoneResult {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const { stageFiles, onErrorRef } = useFileStaging({ onFiles, onError });

  const dragTarget = useFileDropTarget((files) => { if (files.length > 0) stageFiles(files); });

  // Mirrors the drag-target's own read-error state into the `onError` prop
  // so a host that already has a single error-display slot (matching the
  // origin `DropZone`'s `onError` contract) doesn't need a second one just
  // for drops; `dragTarget.dropReadError` remains available directly too
  // for a host that prefers to render its own inline banner instead.
  useEffect(() => {
    if (dragTarget.dropReadError) onErrorRef.current?.(dragTarget.dropReadError);
  }, [dragTarget.dropReadError]);

  function openPicker() {
    inputRef.current?.click();
  }

  function onInputClick() {
    onZoneClick?.();
  }

  function onInputChange(event: ChangeEvent<HTMLInputElement>) {
    const picked = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = '';
    if (picked.length > 0) stageFiles(picked);
  }

  useClipboardFilePaste({ enablePaste, stageFiles });

  return {
    inputRef,
    dragOver: dragTarget.draggingFiles,
    dropReadError: dragTarget.dropReadError,
    openPicker,
    onZoneDragEnter: dragTarget.onDragEnter,
    onZoneDragOver: dragTarget.onDragOver,
    onZoneDragLeave: dragTarget.onDragLeave,
    onZoneDrop: dragTarget.onDrop,
    onInputChange,
    onInputClick,
  };
}
