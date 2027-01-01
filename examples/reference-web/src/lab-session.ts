import { useEffect, useState, type RefObject } from 'react';
import type { FrontendSessionBridge } from '@jini-ai/chat/react';

/** End the lab stream before Chromium interrupts it, and reattach a cached page on return. */
export function useLabSessionLifetime(bridge: RefObject<FrontendSessionBridge | null>) {
  const [generation, setGeneration] = useState(0);
  useEffect(() => {
    // Reload can cancel EventSource after beforeunload but before pagehide. React's
    // unmount cleanup only runs for in-document navigation.
    const leave = (event: BeforeUnloadEvent) => {
      if (!event.defaultPrevented) bridge.current?.close();
    };
    const resume = (event: PageTransitionEvent) => {
      if (event.persisted) setGeneration(previous => previous + 1);
    };
    window.addEventListener('beforeunload', leave);
    window.addEventListener('pageshow', resume);
    return () => {
      window.removeEventListener('beforeunload', leave);
      window.removeEventListener('pageshow', resume);
    };
  }, [bridge]);
  return generation;
}
