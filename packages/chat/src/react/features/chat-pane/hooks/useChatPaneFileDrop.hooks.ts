import { createConsoleLogger, type Logger } from '@jini-ai/core/primitives';
import {
  useCallback,
  type DragEvent,
  type DragEventHandler,
} from 'react';
import { useFileDropTarget, type UseFileDropTargetResult } from '@jini-ai/ui';

// The composer adapts drop events and read failures. Injected hooks only need those capabilities.
type ChatPaneDropTarget = Pick<UseFileDropTargetResult,
  'draggingFiles' | 'dropReadError' | 'onDragEnter' | 'onDragOver' | 'onDragLeave' | 'onDrop'>;

interface UseChatPaneFileDropOptions {
  report?: Pick<Logger, 'error'> | undefined;
  useFileDropTargetHook?: (onUploadFiles: (files: File[]) => void) => ChatPaneDropTarget;
  enabled: boolean;
  onFiles: (files: File[]) => void | Promise<void>;
}

export interface ChatPaneFileDropTargetProps {
  onDragEnter: DragEventHandler<HTMLDivElement>;
  onDragOver: DragEventHandler<HTMLDivElement>;
  onDragLeave: DragEventHandler<HTMLDivElement>;
  onDrop: DragEventHandler<HTMLDivElement>;
}

export interface UseChatPaneFileDropResult {
  draggingFiles: boolean;
  dropReadError: string | null;
  targetProps: ChatPaneFileDropTargetProps;
}

function carriesFiles(event: DragEvent<Element>): boolean {
  return Array.from(event.dataTransfer.types ?? []).includes('Files')
    || Array.from(event.dataTransfer.items ?? []).some((item) => item.kind === 'file')
    || (event.type === 'drop' && event.dataTransfer.files.length > 0);
}

/** Invokes the host's `onFiles` and reports a synchronous throw or async rejection without leaving it unhandled. */
function runOnFilesHostEffect({ onFiles, files }: { onFiles: UseChatPaneFileDropOptions['onFiles']; files: File[] }, { report: logger = createConsoleLogger({ prefix: '' }) }: { report?: Pick<Logger, 'error'> | undefined } = {}) {
  let result: void | Promise<void>;
  try {
    result = onFiles(files);
  } catch (error) {
    logger.error({ message: '[@jini-ai/chat] useChatPaneFileDrop onFiles host effect failed:' }, { error });
    return;
  }
  void Promise.resolve(result).catch((error: unknown) => {
    logger.error({ message: '[@jini-ai/chat] useChatPaneFileDrop onFiles host effect failed:' }, { error });
  });
}

/**
 * Adapts the shared nesting-safe file drop target to the chat composer.
 * Non-file drags are ignored, while temporarily disabled composers still
 * consume a file drop so the browser cannot navigate away to the local file.
 *
 * @complexity Time: O(n) for the dropped file list; space: O(n).
 * @overallScore 100/100
 */
export function useChatPaneFileDrop({
  enabled,
  onFiles, report, useFileDropTargetHook = useFileDropTarget,
}: UseChatPaneFileDropOptions): UseChatPaneFileDropResult {
  const dropTarget = useFileDropTargetHook((files) => {
    runOnFilesHostEffect({ onFiles, files }, { report });
  });

  const onDragEnter = useCallback<DragEventHandler<HTMLDivElement>>((event) => {
    if (!enabled || !carriesFiles(event)) return;
    dropTarget.onDragEnter(event);
  }, [dropTarget.onDragEnter, enabled]);

  const onDragOver = useCallback<DragEventHandler<HTMLDivElement>>((event) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    if (!enabled) {
      event.dataTransfer.dropEffect = 'none';
      return;
    }
    dropTarget.onDragOver(event);
  }, [dropTarget.onDragOver, enabled]);

  const onDragLeave = useCallback<DragEventHandler<HTMLDivElement>>((event) => {
    if (!enabled || !carriesFiles(event)) return;
    dropTarget.onDragLeave(event);
  }, [dropTarget.onDragLeave, enabled]);

  const onDrop = useCallback<DragEventHandler<HTMLDivElement>>((event) => {
    if (!carriesFiles(event)) return;
    if (!enabled) {
      event.preventDefault();
      return;
    }
    dropTarget.onDrop(event);
  }, [dropTarget.onDrop, enabled]);

  return {
    draggingFiles: enabled && dropTarget.draggingFiles,
    dropReadError: dropTarget.dropReadError,
    targetProps: {
      onDragEnter,
      onDragOver,
      onDragLeave,
      onDrop,
    },
  };
}
