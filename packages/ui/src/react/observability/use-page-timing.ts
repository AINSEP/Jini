import { useEffect, useRef } from 'react';
import type { PageTimings, PageView } from '../../browser/page-timings.js';
import { usePageTimings } from './context.js';

export interface UsePageTimingOptions {
  /** The route pattern, with dynamic segments and query values omitted. */
  readonly name: string;
  /** True once this page's real content is on screen; false while it still shows the previous page's data. */
  readonly ready: boolean;
  /** Set when the content could not load. */
  readonly errorCode?: string | undefined;
  /** The `event.timeStamp` of the navigation that led here. Without it, timing starts at route commit. */
  readonly navigatedAt?: number | undefined;
}

interface OpenView {
  readonly timings: PageTimings;
  readonly name: string;
  readonly view: PageView;
  leaving: boolean;
}

/**
 * Times one page from the moment it is shown until its content is ready. Records nothing
 * when the provider has no `pageTimings`.
 */
export function usePageTiming({ name, ready, errorCode, navigatedAt }: UsePageTimingOptions): void {
  const timings = usePageTimings({});
  const current = useRef<OpenView | null>(null);
  useEffect(() => {
    if (timings === null) return;
    let open = current.current;
    if (open?.name !== name || open.timings !== timings) {
      open = { timings, name, view: timings.startView({ name, navigatedAt }), leaving: false };
      current.current = open;
    }
    open.leaving = false;
    const owned = open;
    return () => {
      owned.leaving = true;
      // StrictMode runs the effect again straight away; only a real departure is still leaving.
      queueMicrotask(() => { if (owned.leaving) owned.view.abandon(); });
    };
  }, [timings, name, navigatedAt]);
  useEffect(() => {
    if (errorCode !== undefined) current.current?.view.failed({ code: errorCode });
    else if (ready) current.current?.view.ready();
  }, [timings, name, ready, errorCode]);
}
