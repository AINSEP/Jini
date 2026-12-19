import { useEffect, type RefObject } from 'react';
import type { BoardCanvasProps, BoardViewport } from './ports.js';

function imageFile(files: FileList | null | undefined): File | undefined {
  return Array.from(files ?? []).find(file => /^image\/(png|jpeg|webp)$/u.test(file.type) && file.size <= 8 * 1024 * 1024);
}

function bindDrops({ root, route }: {
  root: HTMLDivElement;
  route: (file: File, point: { x: number; y: number }) => void;
}): () => void {
  function dragover(event: DragEvent): void {
    if (event.dataTransfer?.types.includes('Files')) event.preventDefault();
  }
  function drop(event: DragEvent): void {
    if (!event.dataTransfer?.files.length) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const file = imageFile(event.dataTransfer.files);
    if (file) route(file, { x: event.clientX, y: event.clientY });
  }
  function paste(event: ClipboardEvent): void {
    if (!event.clipboardData?.files.length) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const file = imageFile(event.clipboardData.files);
    const bounds = root.getBoundingClientRect();
    if (file) route(file, { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 });
  }
  root.addEventListener('dragover', dragover, true);
  root.addEventListener('drop', drop, true);
  root.addEventListener('paste', paste, true);
  return () => {
    root.removeEventListener('dragover', dragover, true);
    root.removeEventListener('drop', drop, true);
    root.removeEventListener('paste', paste, true);
  };
}

export function useCanvasGuards({ root, viewport, props, refresh }: {
  refresh: () => void;
  root: RefObject<HTMLDivElement | null>;
  viewport: RefObject<BoardViewport>;
  props: Pick<BoardCanvasProps, 'mode' | 'board' | 'placeImage'>;
}): void {
  const { mode, board, placeImage } = props;
  useEffect(() => {
    const node = root.current;
    if (!node) return;
    // Capture scroll even when an ancestor only becomes scrollable after mounting.
    const parents: EventTarget[] = [node.ownerDocument];
    for (let parent = node.parentElement; parent; parent = parent.parentElement) parents.push(parent);
    for (const parent of parents) parent.addEventListener('scroll', refresh, { passive: true });
    node.addEventListener('pointerenter', refresh);
    return () => {
      for (const parent of parents) parent.removeEventListener('scroll', refresh);
      node.removeEventListener('pointerenter', refresh);
    };
  }, [root, refresh]);
  useEffect(() => {
    const node = root.current;
    if (!node) return;
    return bindDrops({
      root: node,
      route: (file, point) => {
        if (mode !== 'editable' || !placeImage) return;
        const bounds = node.getBoundingClientRect();
        const view = viewport.current;
        placeImage({
          file, boardId: board.id, expectedRevision: board.revision,
          x: (point.x - bounds.left) / view.zoom - view.x, y: (point.y - bounds.top) / view.zoom - view.y,
        });
      },
    });
  }, [root, viewport, mode, board.id, board.revision, placeImage]);
}
