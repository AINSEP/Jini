import type { TraceTimingRow } from '@jini-ai/core/contracts/observability';
import { type Translate } from '@jini-ai/core/text';

import { useFetchQuery } from '../../react/kit.js';

import type { SpeedReport } from './hooks/use-speed.hooks.js';
import { formatDuration, scopeKey, scopeQuery, speedKindLabel, type TraceScope } from './speed-rules.js';
import { formatToolGapTime } from './tool-gaps-rules.js';
import { TraceLoad } from './trace-load.js';
import type { TracePort } from './trace-port.js';

const PER_KIND = 3;
const RECENT_FAILURES = 5;
const MAX_GROUPS = 500;

interface OverviewProps {
  t: Translate;
  locale: string | undefined;
  read: TracePort;
  scope: TraceScope;
  useFetchQueryHook?: typeof useFetchQuery;
  now?: () => number;
}

/** Whether recording is on, when it last heard anything, the slowest of each kind and what failed. */
export function TraceOverview({ t, locale, read, scope, useFetchQueryHook = useFetchQuery, now = Date.now }: OverviewProps) {
  const latest = useFetchQueryHook({
    key: ['observability', 'overview', 'latest', String(scope.revision)],
    fetch: (): Promise<SpeedReport> => read.readTimings({ since: 0, sort: 'lastSeen', limit: MAX_GROUPS }),
  }, { staleTime: 0 });
  const windowed = useFetchQueryHook({
    key: ['observability', 'overview', 'slowest', ...scopeKey({ scope })],
    fetch: (): Promise<SpeedReport> => read.readTimings({ ...scopeQuery({ scope, now: now() }), sort: 'max', limit: MAX_GROUPS }),
  }, { staleTime: 0 });
  return <section className="jini-settings-section" aria-label={t('Recording')}>
    <TraceLoad t={t} query={latest}>{(report: SpeedReport) => <Recording t={t} locale={locale} report={report} />}</TraceLoad>
    <TraceLoad t={t} query={windowed}>{(report: SpeedReport) => <Highlights t={t} locale={locale} report={report} />}</TraceLoad>
  </section>;
}

function when({ at, locale }: { at: number; locale: string | undefined }) {
  const iso = new Date(at).toISOString();
  return <time dateTime={iso}>{formatToolGapTime({ at: iso, locale })}</time>;
}

function Recording({ t, locale, report }: { t: Translate; locale: string | undefined; report: SpeedReport }) {
  if (report.recording === false) return <p role="status">{t('Speed recording is off.')}</p>;
  const last = report.rows.reduce((max, row) => Math.max(max, row.lastSeenAt), 0);
  return <p role="status">
    {t('Speed recording is on.')}{' '}
    {last === 0 ? t('Nothing has been recorded yet.') : <>{t('Last record')}: {when({ at: last, locale })}</>}
  </p>;
}

/** The first few rows of each kind; the rows arrive slowest first. */
function slowestByKind(rows: readonly TraceTimingRow[]): [string, TraceTimingRow[]][] {
  const kinds = new Map<string, TraceTimingRow[]>();
  for (const row of [...rows].sort((a, b) => b.maxMs - a.maxMs)) {
    const group = kinds.get(row.kind) ?? [];
    if (group.length < PER_KIND) group.push(row);
    kinds.set(row.kind, group);
  }
  return [...kinds];
}

function Highlights({ t, locale, report }: { t: Translate; locale: string | undefined; report: SpeedReport }) {
  if (report.recording === false) return null;
  if (report.rows.length === 0) return <p>{t('Nothing was measured in this time window.')}</p>;
  const failures = report.rows.filter((row) => row.failed > 0).sort((a, b) => b.lastSeenAt - a.lastSeenAt).slice(0, RECENT_FAILURES);
  return <>
    <h3>{t('Slowest by kind')}</h3>
    <div className="jini-observability-overview-kinds">
      {slowestByKind(report.rows).map(([kind, rows]) => <div key={kind}>
        <h4>{t(speedKindLabel({ kind }))}</h4>
        <ul>{rows.map((row) => <li key={row.name}><span>{row.name}</span> <span>{formatDuration({ ms: row.maxMs, locale })}</span></li>)}</ul>
      </div>)}
    </div>
    <h3>{t('Recent failures')}</h3>
    {failures.length === 0 ? <p>{t('No failures were recorded in this time window.')}</p> : <ul>
      {failures.map((row) => <li key={`${row.kind} ${row.name}`}>
        <span>{row.name}</span> <span>{t(speedKindLabel({ kind: row.kind }))}</span>{' '}
        <span className="jini-observability-speed-failed">{t('Failures')}: {row.failed}</span>{' '}
        <span>{t('Last seen')}: {when({ at: row.lastSeenAt, locale })}</span>
      </li>)}
    </ul>}
    {report.truncated ? <p className="jini-field-hint">{t('This is a partial view: some recorded data was left out of these numbers.')}</p> : null}
  </>;
}
