import type { TraceLaunch, TraceLaunches } from '@jini-ai/core/contracts/observability';
import { type Translate } from '@jini-ai/core/text';

import { useLaunches } from './hooks/use-speed.hooks.js';
import { LAUNCH_STATUS_LABELS, type TraceScope } from './speed-rules.js';
import { formatToolGapTime } from './tool-gaps-rules.js';
import { TraceLoad } from './trace-load.js';
import type { TracePort } from './trace-port.js';

const COLUMNS = ['Started', 'How it ended', 'App version', 'Computer', 'Chip', 'System version'] as const;

interface LaunchesPanelProps {
  t: Translate;
  locale: string | undefined;
  read: NonNullable<TracePort['readLaunches']>;
  scope: TraceScope;
  useLaunchesHook?: typeof useLaunches;
}

/** Every recorded start of the app and how it ended, newest first. */
export function LaunchesPanel({ t, locale, read, scope, useLaunchesHook = useLaunches }: LaunchesPanelProps) {
  const query = useLaunchesHook({ read, scope });
  return <section className="jini-settings-section" aria-label={t('Launches')}>
    <h3>{t('Launches')}</h3>
    <TraceLoad t={t} query={query}>{(report: TraceLaunches) => <Launches t={t} locale={locale} report={report} />}</TraceLoad>
  </section>;
}

function Launches({ t, locale, report }: { t: Translate; locale: string | undefined; report: TraceLaunches }) {
  if (report.recording === false) return <p>{t('Speed recording is off.')}</p>;
  if (report.launches.length === 0) return <p>{t('No launches were recorded in this time window.')}</p>;
  return <>
    <div className="jini-observability-queries-scroll">
      <table className="jini-observability-speed-table">
        <thead><tr>{COLUMNS.map((column) => <th key={column} scope="col">{t(column)}</th>)}</tr></thead>
        <tbody>{report.launches.map((launch) => <Launch key={launch.launchId} t={t} locale={locale} launch={launch} />)}</tbody>
      </table>
    </div>
    {report.truncated ? <p className="jini-field-hint">{t('Only the newest launches are shown.')}</p> : null}
  </>;
}

function Launch({ t, locale, launch }: { t: Translate; locale: string | undefined; launch: TraceLaunch }) {
  const at = new Date(launch.startedAt).toISOString();
  const unknown = t('Not known');
  return <tr>
    <th scope="row"><time dateTime={at}>{formatToolGapTime({ at, locale })}</time></th>
    <td className={launch.status === 'ended_unexpectedly' ? 'jini-observability-speed-failed' : undefined}>{t(LAUNCH_STATUS_LABELS[launch.status])}</td>
    <td>{launch.appVersion ?? unknown}</td>
    <td>{launch.computerModel ?? unknown}</td>
    <td>{launch.cpuModel ?? launch.arch}</td>
    <td>{launch.os} {launch.osVersion}</td>
  </tr>;
}
