import { useCallback, useEffect, useLayoutEffect, useRef, useState, type DragEvent } from 'react';
import { FILE_SYSTEM_READ_ERROR_MESSAGE, isFileSystemReadError } from '../utils/file-system-errors.js';
import { filesFromDataTransfer } from '../utils/file-transfer.js';

export interface UseFileDropTargetOptions {
  disabled?: boolean;
  mode?: 'expand-directories' | 'native-files';
}

export interface UseFileDropTargetResult {
  draggingFiles: boolean;
  /** A native drop callback is still pending. */
  busy: boolean;
  dropReadError: string | null;
  clearDropReadError: () => void;
  onDragEnter: (event: DragEvent<Element>) => void;
  onDragOver: (event: DragEvent<Element>) => void;
  onDragLeave: (event: DragEvent<Element>) => void;
  /** A native drop returns the host callback's completion, including a rejection. */
  onDrop: (event: DragEvent<Element>) => void | Promise<void>;
}

/**
 * A generic drop target: nesting-depth-tracked drag-over state (`dragenter`/
 * `dragleave` fire for every descendant element, so a naive boolean would
 * flicker off while dragging over a child element — `dragDepthRef` is what
 * avoids that), and a drop handler that recursively expands dropped folders
 * via `utils/file-transfer.ts`'s `filesFromDataTransfer`.
 *
 * Promoted (2026-07-18) from `features/asset-tree-browser`'s
 * `useAssetTreeDragUpload` (itself already fully generic — no asset-tree
 * types) once `features/file-dropzone/` needed the identical shape, so a
 * second feature reuses one hook instead of a near-duplicate copy.
 * The original tree-only alias was retired; continuing consumers use this hook directly.
 */
export function useFileDropTarget(
  onUploadFiles: (files: File[]) => unknown,
  { disabled = false, mode = 'expand-directories' }: UseFileDropTargetOptions = {},
): UseFileDropTargetResult {
  const [draggingFiles, setDraggingFiles] = useState(false);
  const [dropReadError, setDropReadError] = useState<string | null>(null);
  const { busy, busyRef, runNativeDrop } = useNativeDrop();
  const dragDepthRef = useRef(0);
  const expansionGeneration = useRef(0);
  const native = mode === 'native-files';
  const filterTransfers = native || disabled;
  const onUploadFilesRef = useRef(onUploadFiles);
  onUploadFilesRef.current = onUploadFiles;

  const clearDropReadError = useCallback(() => setDropReadError(null), []);

  const resetDrop = useCallback(() => {
    dragDepthRef.current = 0;
    setDraggingFiles(false);
    setDropReadError(null);
  }, []);

  useLayoutEffect(() => {
    if (disabled) resetDrop();
    // An old directory read can resolve after a disable/re-enable cycle or unmount.
    return () => {
      expansionGeneration.current += 1;
      dragDepthRef.current = 0;
    };
  }, [disabled, resetDrop]);

  useDropReset({ draggingFiles, dragDepthRef, setDraggingFiles, native });

  const onDragEnter = useCallback((event: DragEvent<Element>) => {
    if (filterTransfers && !hasFiles(event.dataTransfer)) return;
    event.preventDefault();
    if (disabled || busyRef.current) {
      // Cancel browser handling without arming the target while uploads are unavailable.
      event.dataTransfer.dropEffect = 'none';
      return;
    }
    dragDepthRef.current += 1;
    setDraggingFiles(true);
  }, [busyRef, disabled, filterTransfers]);

  const onDragOver = useCallback((event: DragEvent<Element>) => {
    if (filterTransfers && !hasFiles(event.dataTransfer)) return;
    event.preventDefault();
    const blocked = disabled || busyRef.current;
    event.dataTransfer.dropEffect = blocked ? 'none' : 'copy';
    // A target mounted under the pointer may see dragover without a prior dragenter.
    if (native && !blocked) {
      dragDepthRef.current = Math.max(1, dragDepthRef.current);
      setDraggingFiles(true);
    }
  }, [busyRef, disabled, filterTransfers, native]);

  const onDragLeave = useCallback((event: DragEvent<Element>) => {
    if (filterTransfers && !hasFiles(event.dataTransfer)) return;
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      dragDepthRef.current = 0;
      setDraggingFiles(false);
      return;
    }
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDraggingFiles(false);
  }, [filterTransfers]);

  const onDrop = useCallback((event: DragEvent<Element>) => {
    const { dataTransfer } = event;
    if (filterTransfers && !hasFiles(dataTransfer)) return;
    event.preventDefault();
    // Capture handlers in these modes own the file drop even when a child also accepts drops.
    if (filterTransfers) event.stopPropagation();
    resetDrop();
    // Also check the ref so two drops in the same render cannot start overlapping uploads.
    if (disabled || busyRef.current) {
      dataTransfer.dropEffect = 'none';
      return;
    }
    if (native) {
      // The browser protects the transfer after dispatch, so copy and deliver synchronously.
      const files = Array.from(dataTransfer.files);
      return runNativeDrop(files, onUploadFilesRef.current);
    }
    const generation = expansionGeneration.current;
    const isCurrent = () => generation === expansionGeneration.current;
    void expandDrop({ dataTransfer, isCurrent, onUploadFilesRef, setDropReadError });
  }, [busyRef, disabled, filterTransfers, native, resetDrop, runNativeDrop]);

  return { draggingFiles, busy, dropReadError, clearDropReadError, onDragEnter, onDragOver, onDragLeave, onDrop };
}

function useNativeDrop() {
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  const runNativeDrop = useCallback((files: File[], upload: (files: File[]) => unknown) => {
    // File drag metadata can outlive the files it advertised, for example for an empty folder.
    if (files.length === 0) return;
    busyRef.current = true;
    const release = () => {
      busyRef.current = false;
      setBusy(false);
    };
    try {
      const outcome = upload(files) as PromiseLike<unknown> | undefined;
      // Legacy callbacks may return a synchronous value. Only thenables keep the target busy.
      if (typeof outcome?.then === 'function') {
        setBusy(true);
        return Promise.resolve(outcome).then(() => undefined).finally(release);
      }
    } catch (error) {
      // Preserve synchronous exception delivery for callers that handle errors at dispatch.
      release();
      throw error;
    }
    release();
  }, []);

  return { busy, busyRef, runNativeDrop };
}

function hasFiles(dataTransfer: DataTransfer | null): boolean {
  return Array.from(dataTransfer?.types ?? []).includes('Files');
}

async function expandDrop({
  dataTransfer,
  isCurrent,
  onUploadFilesRef,
  setDropReadError,
}: {
  dataTransfer: DataTransfer;
  isCurrent: () => boolean;
  onUploadFilesRef: { current: (files: File[]) => void };
  setDropReadError: (error: string) => void;
}): Promise<void> {
  try {
    const dropped = await filesFromDataTransfer(dataTransfer);
    // Only the lifetime that started the read can publish its results.
    if (isCurrent() && dropped.length > 0) onUploadFilesRef.current(dropped);
  } catch (error) {
    if (!isFileSystemReadError(error)) throw error;
    if (isCurrent()) setDropReadError(FILE_SYSTEM_READ_ERROR_MESSAGE);
  }
}

function useDropReset({ draggingFiles, dragDepthRef, setDraggingFiles, native }: { draggingFiles: boolean; native: boolean; dragDepthRef: { current: number }; setDraggingFiles: (value: boolean) => void }): void {
  // This target's own `onDrop`/`onDragLeave` are not guaranteed to run when a drag ends: a host that
  // handles a drop itself in the capture phase and stops propagation (a host's folder-drop-to-path) or a
  // drag that ends elsewhere leaves the drag-over state stuck on. Window-capture listeners run before
  // any element handler, so no `stopPropagation` can skip them. Registered only while dragging.
  useEffect(() => {
    if (!draggingFiles) return undefined;
    const reset = () => {
      dragDepthRef.current = 0;
      setDraggingFiles(false);
    };
    const resetOnDrop = (event: globalThis.DragEvent) => {
      // A native target leaves internal drags alone, including drops caught at the window.
      if (!native || hasFiles(event.dataTransfer)) reset();
    };
    window.addEventListener('drop', resetOnDrop, true);
    window.addEventListener('dragend', reset, true);
    return () => {
      window.removeEventListener('drop', resetOnDrop, true);
      window.removeEventListener('dragend', reset, true);
    };
  }, [draggingFiles, dragDepthRef, setDraggingFiles, native]);
}
