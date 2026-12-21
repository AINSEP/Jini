import { useCallback, useEffect, useRef, useState } from 'react';

export function useEditorFullscreen() {
  const [fullscreen, setFullscreen] = useState(false);
  const native = useRef(false);
  const mounted = useRef(true);
  const exit = useCallback(() => {
    setFullscreen(false);
    if (native.current && document.fullscreenElement) void document.exitFullscreen().catch(() => {});
  }, []);
  useEffect(() => {
    mounted.current = true;
    const changed = () => {
      if (native.current && !document.fullscreenElement) {
        native.current = false;
        setFullscreen(false);
      }
    };
    document.addEventListener('fullscreenchange', changed);
    return () => {
      mounted.current = false;
      document.removeEventListener('fullscreenchange', changed);
      if (native.current && document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    };
  }, []);
  const enter = () => {
    setFullscreen(true);
    if (document.fullscreenElement || !document.documentElement.requestFullscreen) return;
    void document.documentElement.requestFullscreen().then(() => {
      if (mounted.current) native.current = true;
      else if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    }).catch(() => {});
  };
  return { fullscreen, toggle: fullscreen ? exit : enter };
}
