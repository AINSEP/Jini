/**
 * @file A lazy view loader that offers recovery when its import fails. React and the browser arrive as
 * ports, so this module imports no framework and reads no global.
 */
import { isStaleChunkError, loadErrorText, reloadCurrentTab, staleChunkTitle, STALE_CHUNK_MESSAGE, tryReloadStaleChunk } from './stale-chunk.js';

/** The part of React the loader calls. Method syntax lets React's narrower overloads satisfy it. */
export interface RecoverableLazyReact {
  createElement(type: unknown, props: object | null, ...children: unknown[]): unknown;
  lazy(load: () => Promise<{ default: never }>): unknown;
  useState<S>(initial: () => S): [S, (value: S) => void];
}

/** Read on demand, so server rendering can leave both absent. */
export interface RecoverableLazyBrowser {
  window?: Parameters<typeof tryReloadStaleChunk>[0];
  document?: Parameters<typeof staleChunkTitle>[1];
}

/** Bind the loader once, then call the result for each view it loads. */
export function createRecoverableLazy({ react, browser }: {
  react: RecoverableLazyReact;
  browser: () => RecoverableLazyBrowser;
}) {
  const { createElement, useState } = react;
  // React types a lazy payload as a component. The port cannot name that type without importing React.
  const lazy = react.lazy as (load: () => Promise<{ default: unknown }>) => unknown;

  function LoadFailure({ title, error, stale, retry }: {
    title: string; error: unknown; stale: boolean; retry: () => void;
  }) {
    function reload() {
      const view = browser().window;
      if (view) reloadCurrentTab(view);
    }
    return createElement('div', { className: 'jini-kit-error', role: 'alert' },
      createElement('p', { className: 'jini-kit-error-text' }, stale ? staleChunkTitle(undefined, browser().document) : title),
      createElement('p', null, stale ? STALE_CHUNK_MESSAGE : 'Try again. If the problem continues, report the error below.'),
      stale ? null : createElement('p', null, loadErrorText(error)),
      createElement('button', { type: 'button', className: 'jini-kit-error-retry', onClick: stale ? reload : retry },
        stale ? 'Reload' : 'Try again'));
  }

  /** Share a lazy loader across mounts. A retry replaces the rejected lazy payload. */
  return function recoverableLazy(load: () => Promise<{ default: unknown }>, title: string): unknown {
    function createAttempt(): unknown {
      return lazy(async () => {
        try {
          const { default: View } = await load();
          return { default: ({ viewProps }: { viewProps: object }) => createElement(View, viewProps) };
        } catch (error) {
          // Handle loader failures here so the host's render boundary still owns component crashes.
          const stale = isStaleChunkError(error);
          if (stale) tryReloadStaleChunk(browser().window);
          return { default: ({ retry }: { retry: () => void }) => createElement(LoadFailure, { title, error, stale, retry }) };
        }
      });
    }
    let latest = createAttempt();
    function Outlet(props: object) {
      const [Attempt, setAttempt] = useState(() => latest);
      function retry() {
        latest = createAttempt();
        setAttempt(latest);
      }
      return createElement(Attempt, { viewProps: props, retry });
    }
    return lazy(async () => ({ default: Outlet }));
  };
}
