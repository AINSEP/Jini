import { useRef, type ChangeEvent, type DragEvent, type RefObject } from 'react';
import { useFileDropTarget } from '../../../../browser/useFileDropTarget.js';

export interface UseFileDropzoneParams {
  /** Fully directory-expanded files resolved from a drop or the native picker. */
  onFiles: (files: File[]) => void;
}

export interface UseFileDropzoneResult {
  inputRef: RefObject<HTMLInputElement | null>;
  dragOver: boolean;
  openPicker: () => void;
  onZoneDragEnter: (event: DragEvent<Element>) => void;
  onZoneDragOver: (event: DragEvent<Element>) => void;
  onZoneDragLeave: (event: DragEvent<Element>) => void;
  onZoneDrop: (event: DragEvent<Element>) => void;
  onInputChange: (event: ChangeEvent<HTMLInputElement>) => void;
}

/** Native browse and directory-aware drop staging. The drop target retains the latest callback. */
export function useFileDropzone({ onFiles }: UseFileDropzoneParams): UseFileDropzoneResult {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const dragTarget = useFileDropTarget(onFiles);

  function openPicker() {
    inputRef.current?.click();
  }

  function onInputChange(event: ChangeEvent<HTMLInputElement>) {
    const picked = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = '';
    if (picked.length > 0) onFiles(picked);
  }

  return {
    inputRef,
    dragOver: dragTarget.draggingFiles,
    openPicker,
    onZoneDragEnter: dragTarget.onDragEnter,
    onZoneDragOver: dragTarget.onDragOver,
    onZoneDragLeave: dragTarget.onDragLeave,
    onZoneDrop: dragTarget.onDrop,
    onInputChange,
  };
}
