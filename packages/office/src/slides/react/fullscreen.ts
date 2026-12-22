import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Full screen for one element, or for the whole page without `target`.
 * `fallback` is true when the browser refused, so the styles have to cover the window instead.
 */
export function useEditorFullscreen(target?: () => Element | null): { fullscreen: boolean; toggle(): void; fallback?: boolean } {
  const [fullscreen, setFullscreen] = useState(false);
  const [fallback, setFallback] = useState(false);
  const native = useRef<Element | null>(null);
  const mounted = useRef(true);
  const leave = useCallback((element: Element | null) => {
    if (element && document.fullscreenElement === element) void document.exitFullscreen().catch(() => {});
  }, []);
  const exit = useCallback(() => {
    setFullscreen(false);
    setFallback(false);
    leave(native.current);
  }, [leave]);
  useEffect(() => {
    mounted.current = true;
    const changed = () => {
      if (native.current && document.fullscreenElement !== native.current) {
        native.current = null;
        setFullscreen(false);
      }
    };
    document.addEventListener('fullscreenchange', changed);
    return () => {
      mounted.current = false;
      document.removeEventListener('fullscreenchange', changed);
      leave(native.current);
    };
  }, [leave]);
  // The browser only handles Escape for real full screen. A dialog or menu keeps its own Escape.
  useEffect(() => {
    if (!fallback) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !(event.target as Element).closest?.('dialog')) exit();
    };
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
  }, [fallback, exit]);
  const enter = () => {
    setFullscreen(true);
    const element = target?.() ?? document.documentElement;
    // A page that is already full screen has nothing more to ask for.
    if (element === document.documentElement && document.fullscreenElement) return;
    const refused = () => { if (mounted.current) setFallback(true); };
    if (!element.requestFullscreen) return refused();
    void element.requestFullscreen().then(() => {
      if (mounted.current) native.current = element;
      else leave(element);
    }).catch(refused);
  };
  return { fullscreen, toggle: fullscreen ? exit : enter, fallback };
}
