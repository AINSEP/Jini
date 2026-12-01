/** View selection, fullscreen and body scroll lock for the custom-content modal. */
import { useEffect, useRef, useState, type RefObject } from 'react';
import { findActiveView, resolveInitialViewId, type PreviewModalViewLike } from '../../rules.js';

export interface UsePreviewModalShellOptions<V extends PreviewModalViewLike> {
  views: readonly V[];
  initialViewId?: string | undefined;
  /** Fires on mount and selection changes so hosts can fetch their content. */
  onView?: ((viewId: string) => void) | undefined;
  onClose: () => void;
  useFullscreenHook?: typeof useFullscreen;
  useBodyScrollLockHook?: typeof useBodyScrollLock;
}

export interface PreviewModalShellController<V extends PreviewModalViewLike> {
  activeId: string;
  setActiveId: (id: string) => void;
  activeView: V | undefined;
  fullscreen: boolean;
  enterFullscreen: () => void;
  exitFullscreen: () => void;
  stageRef: RefObject<HTMLDivElement | null>;
}

/** First Escape leaves fullscreen; a later Escape dismisses the overlay. */
function useEscapeDismiss({ fullscreen, setFullscreen, onClose }: {
  fullscreen: boolean; setFullscreen: (next: boolean) => void; onClose: () => void;
}) {
  // Close on Escape. In fullscreen, the first Escape exits fullscreen
  // instead of dismissing the whole modal.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (fullscreen) {
        setFullscreen(false);
        return;
      }
      onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose, fullscreen]);

}

/** Fullscreen flag + enter/exit; Escape in fullscreen exits it instead of closing the modal. */
function useFullscreen({ stageRef, onClose, useEscapeDismissHook = useEscapeDismiss }: {
  stageRef: RefObject<HTMLDivElement | null>;
  onClose: () => void;
  useEscapeDismissHook?: typeof useEscapeDismiss;
}) {
  const [fullscreen, setFullscreen] = useState(false);

  useEscapeDismissHook({ fullscreen, setFullscreen, onClose });

  // Mirror native fullscreen state into React so a browser-level Escape
  // (consumed by the browser, not always delivered as a keydown) still
  // clears the `fullscreen` flag in lock-step.
  useEffect(() => {
    const onFsChange = () => {
      if (!document.fullscreenElement) setFullscreen(false);
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  function enterFullscreen() {
    const el = stageRef.current;
    if (el && typeof el.requestFullscreen === 'function') {
      el.requestFullscreen()
        .then(() => setFullscreen(true))
        .catch(() => setFullscreen(true));
    } else {
      setFullscreen(true);
    }
  }

  function exitFullscreen() {
    if (document.fullscreenElement && document.exitFullscreen) {
      document.exitFullscreen().catch(() => {});
    }
    setFullscreen(false);
  }

  return { fullscreen, enterFullscreen, exitFullscreen };
}

/** Lock body scroll while mounted. */
function useBodyScrollLock() {
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);
}

export function usePreviewModalShell<V extends PreviewModalViewLike>({
  views, initialViewId, onView, onClose,
  useFullscreenHook = useFullscreen, useBodyScrollLockHook = useBodyScrollLock,
}: UsePreviewModalShellOptions<V>): PreviewModalShellController<V> {
  const [activeId, setActiveId] = useState<string>(resolveInitialViewId({ views, initialViewId }));
  const stageRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => { onView?.(activeId); }, [activeId, onView]);
  const fullscreenState = useFullscreenHook({ stageRef, onClose });
  useBodyScrollLockHook();
  return { activeId, setActiveId, activeView: findActiveView({ views, activeId }), ...fullscreenState, stageRef };
}
