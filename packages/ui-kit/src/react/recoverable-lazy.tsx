import { createElement, lazy, useState, type ComponentType } from 'react';
import { isStaleChunkError, loadErrorText, reloadCurrentTab, staleChunkTitle, STALE_CHUNK_MESSAGE, tryReloadStaleChunk } from '@jini-ai/core/stale-chunk';

/** Share a lazy loader across mounts. A retry replaces the rejected lazy payload. */
export function recoverableLazy<P extends object>(load: () => Promise<{ default: ComponentType<P> }>, title: string) {
  type AttemptProps = { viewProps: P; retry: () => void };
  function createAttempt() {
    return lazy(async () => {
      try {
        const { default: View } = await load();
        return { default: ({ viewProps }: AttemptProps) => createElement(View, viewProps) };
      } catch (error) {
        // Handle loader failures here so the host's render boundary still owns component crashes.
        const stale = isStaleChunkError(error);
        if (stale) tryReloadStaleChunk(typeof window === 'undefined' ? undefined : window);
        return { default: ({ retry }: AttemptProps) => <LoadFailure title={title} error={error} stale={stale} retry={retry} /> };
      }
    });
  }
  let latest = createAttempt();
  function Outlet(props: P) {
    const [Attempt, setAttempt] = useState(() => latest);
    function retry() {
      latest = createAttempt();
      setAttempt(latest);
    }
    return <Attempt viewProps={props} retry={retry} />;
  }
  return lazy(async () => ({ default: Outlet }));
}

function LoadFailure({ title, error, stale, retry }: {
  title: string; error: unknown; stale: boolean; retry: () => void;
}) {
  const branding = typeof document === 'undefined' ? undefined : document;
  return <div className="jini-kit-error" role="alert">
    <p className="jini-kit-error-text">{stale ? staleChunkTitle(undefined, branding) : title}</p>
    {stale ? <p>{STALE_CHUNK_MESSAGE}</p> : <>
      <p>Try again. If the problem continues, report the error below.</p>
      <p>{loadErrorText(error)}</p>
    </>}
    <button type="button" className="jini-kit-error-retry" onClick={stale ? () => reloadCurrentTab(window) : retry}>
      {stale ? 'Reload' : 'Try again'}
    </button>
  </div>;
}
