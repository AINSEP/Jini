import { useLayoutEffect, useRef, useState } from 'react';
import { tryRecordFailureReference, type ActionFailureReporter } from '@jini-ai/core/errors/reporter';
import { loadErrorText, reloadCurrentTab, staleChunkTitle, STALE_CHUNK_MESSAGE } from '@jini-ai/core/stale-chunk';
import type { AdminTabViewProps, LoadFailureProps } from './bind-react.js';

type TabLoadFailureProps = LoadFailureProps<AdminTabViewProps> & {
  appName: string | undefined;
  reporter: ActionFailureReporter | undefined;
};

function useFailureDetail({ error, stale, incident, reporter }: TabLoadFailureProps) {
  const reported = useRef(false);
  const [reference, setReference] = useState<string | null>();
  useLayoutEffect(() => {
    // Deployment reloads are expected, and effect replay must not record the same incident twice.
    if (stale || !reporter || reported.current) return;
    reported.current = true;
    setReference(tryRecordFailureReference({ ...incident, error }, { reporter }) ?? null);
  }, [error, incident, reporter, stale]);
  // Keep loader diagnostics private while the reporter is assigning an incident reference.
  if (stale || (reporter && reference === undefined)) return undefined;
  return reference ? `Error reference: ${reference}` : loadErrorText(error);
}

export function TabLoadFailure({ useFailureDetailHook = useFailureDetail, ...props }: TabLoadFailureProps & {
  useFailureDetailHook?: typeof useFailureDetail;
}) {
  const { viewProps: { onLoadFailureChange }, stale, title, retry, appName } = props;
  const detail = useFailureDetailHook(props);
  useLayoutEffect(() => {
    onLoadFailureChange?.(true);
    return () => onLoadFailureChange?.(false);
  }, [onLoadFailureChange]);

  const branding = typeof document === 'undefined' ? undefined : document;
  return (
    <div className="jini-kit-error" data-jini-part="admin.tab-load-failure" role="alert" style={{
      display: 'grid', alignContent: 'center', justifyItems: 'center', textAlign: 'center',
      minBlockSize: 'min(50vh, 24rem)', gap: 'var(--jini-space-2, .5rem)', padding: 'var(--jini-space-4, 1rem)',
    }}>
      <svg aria-hidden="true" width="2em" height="2em" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
        <circle cx="12" cy="12" r="9" />
        <path d="M12 7v6m0 2v2" />
      </svg>
      <p className="jini-kit-error-text" style={{ margin: 0 }}>
        {stale ? staleChunkTitle(appName, branding) : title}
      </p>
      <p style={{ margin: 0 }}>
        {stale ? STALE_CHUNK_MESSAGE : 'If the problem continues, report the error below.'}
      </p>
      {detail && <small style={{
        color: 'var(--jini-text-muted, GrayText)', fontSize: 'var(--jini-font-size-xs, .75rem)', overflowWrap: 'anywhere',
      }}>{detail}</small>}
      <button className="jini-kit-error-retry" type="button" onClick={stale ? () => reloadCurrentTab(window) : retry}>
        {stale ? 'Reload' : 'Retry'}
      </button>
    </div>
  );
}
