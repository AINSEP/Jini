import type { ReactNode } from 'react';

import { type Translate } from '@jini-ai/core/text';

import { speedErrorText } from './speed-rules.js';

/** The parts of a fetch query the three states need. */
export interface LoadQuery<Data> {
  data?: Data | undefined;
  error?: Error | null | undefined;
  isFetching?: boolean;
  refetch: () => unknown;
}

/** Loading, failed (with Retry) and loaded, so that none of them can be taken for another. */
export function TraceLoad<Data>({ t, query, children }: { t: Translate; query: LoadQuery<Data>; children: (data: Data) => ReactNode }) {
  if (query.error) {
    return <div className="jini-observability-alert" role="alert">
      <p>{speedErrorText({ error: query.error })}</p>
      <button type="button" className="jini-button" onClick={() => { void query.refetch(); }}>{t('Retry')}</button>
    </div>;
  }
  if (query.data === undefined) return <p role="status">{t('Loading…')}</p>;
  return <>{children(query.data)}</>;
}
