import { mediaFolderDrop } from '../../../core/media-folder-drop.js';
import { useEffect, useState, type DragEvent as ReactDragEvent } from "react";

/** A drag of text or a page element carries no files and is left to the browser. */
function carriesFiles({ dataTransfer }: { dataTransfer: DataTransfer | null }, _optional: Record<string, never> = {}): boolean {
  return Array.from(dataTransfer?.types ?? []).includes("Files");
}

/** The browser opens a file dropped on a page that does not handle it, losing the screen. A drop target
 *  elsewhere on the page has already called `preventDefault` by the time this runs, and keeps its drop. */
function refuseStrayFileDrag(event: DragEvent): void {
  if (event.defaultPrevented || !carriesFiles(event)) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = "none";
}

export function useMediaFileDrop({ takeFiles }: { takeFiles: (files: ArrayLike<File> | null, errors?: string[]) => void }, _optional: Record<string, never> = {}) {
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    window.addEventListener("dragover", refuseStrayFileDrag);
    window.addEventListener("drop", refuseStrayFileDrag);
    return () => {
      window.removeEventListener("dragover", refuseStrayFileDrag);
      window.removeEventListener("drop", refuseStrayFileDrag);
    };
  }, []);
  const onDragOver = (event: ReactDragEvent) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    setDragging(true);
  };
  const onDragLeave = (event: ReactDragEvent) => {
    // Moving between children also fires `dragleave`; only leaving the whole target ends the state.
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
  };
  const onDrop = (event: ReactDragEvent) => {
    if (!carriesFiles(event)) return undefined;
    event.preventDefault();
    setDragging(false);
    const folder = mediaFolderDrop(event.dataTransfer);
    if (folder) return folder.then(({ files, errors }) => takeFiles(files, errors));
    takeFiles(event.dataTransfer.files);
    return undefined;
  };
  return { dragging, dropHandlers: { onDragEnter: onDragOver, onDragOver, onDragLeave, onDrop } };
}
