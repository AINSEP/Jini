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
  /**
   * The `event.timeStamp` of the navigation that led here. Without it, timing starts at route commit.
   * A new value starts a new view even when `name` is unchanged. Without it, a move between two
   * addresses of one route pattern (/items/1 to /items/2) keeps the first view: the second page is
   * not timed, and a view still open carries on into it.
   */
  readonly navigatedAt?: number | undefined;
}

interface OpenView {
  readonly timings: PageTimings;
  readonly name: string;
  readonly navigatedAt: number | undefined;
  readonly view: PageView;
  leaving: boolean;
}

/** Whether the open view still times the page on screen, as on StrictMode's second effect run. */
function isSamePage({ open, timings, name, navigatedAt }: Pick<OpenView, 'timings' | 'name' | 'navigatedAt'> & { open: OpenView }): boolean {
  if (open.timings !== timings || open.name !== name) return false;
  // One route pattern can show two pages in turn; only a new navigation time tells them apart.
  return navigatedAt === undefined || navigatedAt === open.navigatedAt;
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
    if (open === null || !isSamePage({ open, timings, name, navigatedAt })) {
      // A view replaced here keeps the `leaving` its cleanup set, so it is still abandoned.
      open = { timings, name, navigatedAt, view: timings.startView({ name, navigatedAt }), leaving: false };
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
    // `navigatedAt` is listed so a new view on the same route is marked even when `ready` stayed true.
  }, [timings, name, ready, errorCode, navigatedAt]);
}
