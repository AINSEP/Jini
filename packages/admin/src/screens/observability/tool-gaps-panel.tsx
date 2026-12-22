import { useMemo, useState } from 'react';

import type { ToolGapEntry } from '@jini-ai/core/contracts/site/daemon-tool-audit';
import { useFetchQuery } from '../../react/kit.js';

import { type Translate } from '@jini-ai/core/text';

import { formatToolGapTime, groupToolGaps, type ToolGapGroup } from './tool-gaps-rules.js';

/** Reads the owner-only tool-gap projection; the host binds it to its authenticated API client. */
export type ToolGapsRead = () => Promise<{ entries: ToolGapEntry[] }>;

const PAGE_SIZE = 20;

/** The Tool gaps filter reads the server's owner-only audit projection on mount/Refresh.
 * Native inputs/outputs are never fetched; the endpoint returns redacted metadata only. */
export function ToolGapsPanel({ t, read, locale, useFetchQueryHook = useFetchQuery }: { t: Translate; read: ToolGapsRead; locale?: string; useFetchQueryHook?: typeof useFetchQuery; }) {
  const query = useFetchQueryHook({ key: ['observability', 'tool-gaps'], fetch: read }, { staleTime: 0 });
  return <section className="jini-settings-section jini-observability-errors" aria-label={t('Tool gaps')}>
    <div className="jini-observability-errors-toolbar">
      <p className="jini-observability-lede">{t('Bash and file-edit tool gaps, plus other native CLI tool use.')}</p>
      <button type="button" className="jini-button jini-observability-errors-refresh" onClick={() => query.refetch()} disabled={query.isFetching}>{t('Refresh')}</button>
    </div>
    {query.isFetching ? <p role="status">{t('Loading…')}</p> : null}
    {query.error ? <p className="jini-observability-alert" role="alert">{query.error.message}</p> : null}
    {query.data ? <ToolGapList entries={query.data.entries} t={t} locale={locale} /> : null}
  </section>;
}

function ToolGapList({ entries, t, locale }: { entries: ToolGapEntry[]; t: Translate; locale: string | undefined }) {
  const [shown, setShown] = useState(PAGE_SIZE);
  const groups = useMemo(() => groupToolGaps({ entries }), [entries]);
  if (groups.length === 0) {
    return <>
      <p>{t('No tool gaps recorded.')}</p>
      <p className="jini-field-hint">{t('Entries appear here when the assistant falls back to a shell or file-edit tool.')}</p>
    </>;
  }
  return <>
    <ol className="jini-observability-errors-list">
      {groups.slice(0, shown).map(group => <ToolGapRow key={group.key} group={group} t={t} locale={locale} />)}
    </ol>
    {groups.length > shown ? (
      <button type="button" className="jini-button jini-observability-gaps-more" onClick={() => setShown(shown + PAGE_SIZE)}>
        {t('Show more')} ({groups.length - shown})
      </button>
    ) : null}
  </>;
}

function ToolGapRow({ group, t, locale }: { group: ToolGapGroup; t: Translate; locale: string | undefined }) {
  // `groupToolGaps` only creates a group around an entry, so the first one always exists.
  const latest = group.entries[0]!;
  const count = group.entries.length;
  const native = latest.type === 'native_tool_used';
  return <li className="jini-observability-error jini-observability-gap">
    <article className="jini-observability-gap-body">
      <p className="jini-observability-error-meta">
        <span>{t('Last seen')}: <time dateTime={latest.at}>{formatToolGapTime({ at: latest.at, locale })}</time></span>
        <span className="jini-observability-error-pill">{latest.toolUsed}</span>
        <span className="jini-observability-error-pill">{latest.provider}</span>
        <span className="jini-observability-error-pill">{t(native ? 'Native tool used' : 'Tool gap')}</span>
        {count > 1 ? <span className="jini-observability-error-pill jini-observability-error-pill--count" title={`${t('Times recorded')}: ${count}`}>×{count}</span> : null}
      </p>
      <pre className="jini-observability-gap-summary">{latest.summary}</pre>
      {native ? null : <p className="jini-observability-gap-line">{latest.gapLine ?? t('No Tool gap explanation was provided.')}</p>}
      <details className="jini-observability-gap-details">
        <summary>{t('Details')}</summary>
        <p>{latest.site}</p>
        <ul>
          {group.entries.map(entry => <li key={entry.id}>
            <time dateTime={entry.at}>{formatToolGapTime({ at: entry.at, locale })}</time>
            <span>{t('Chat')}: {entry.chatId}</span>
            <span>{t('Run')}: {entry.runId}</span>
            <span>ID: {entry.id}</span>
          </li>)}
        </ul>
      </details>
    </article>
  </li>;
}
