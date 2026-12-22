import { Fragment } from 'react';

import type { TraceTimingExample, TraceTimingRow } from '@jini-ai/core/contracts/observability';
import { type Translate } from '@jini-ai/core/text';

import { useSlowestExamples, useSpeed, type SpeedGroup, type SpeedReader } from './hooks/use-speed.hooks.js';
import { formatDuration, speedErrorText, speedKindLabel, SPEED_WINDOWS, type SpeedWindow } from './speed-rules.js';
import { formatToolGapTime } from './tool-gaps-rules.js';

const WINDOW_LABELS: Record<SpeedWindow, string> = { hour: 'Last hour', day: 'Last 24 hours', week: 'Last 7 days', all: 'All time' };
const COLUMNS = ['Name', 'Kind', 'Count', 'Middle time (p50)', 'Slow time (p95)', 'Slowest', 'Failures'] as const;

interface SpeedPanelProps {
  t: Translate;
  read: SpeedReader;
  locale?: string | undefined;
  useSpeedHook?: typeof useSpeed;
  useSlowestExamplesHook?: typeof useSlowestExamples;
}

/** How long page loads, page changes and server work take, slowest first. */
export function SpeedPanel({ t, read, locale, useSpeedHook = useSpeed, useSlowestExamplesHook = useSlowestExamples }: SpeedPanelProps) {
  const speed = useSpeedHook({ read });
  const { query } = speed;
  return <section className="jini-settings-section jini-observability-errors" aria-label={t('Speed')}>
    <SpeedFilters t={t} speed={speed} />
    {query.isFetching ? <p role="status">{t('Loading…')}</p> : null}
    {query.error ? <p className="jini-observability-alert" role="alert">{speedErrorText({ error: query.error })}</p> : null}
    {query.data ? <SpeedReport t={t} locale={locale} read={read} speed={speed} useSlowestExamplesHook={useSlowestExamplesHook} /> : null}
  </section>;
}

type SpeedController = ReturnType<typeof useSpeed>;

function SpeedFilters({ t, speed }: { t: Translate; speed: SpeedController }) {
  return <div className="jini-observability-speed-filters">
    <label>{t('Time window')}
      <select value={speed.window} onChange={(event) => speed.setWindow(event.target.value as SpeedWindow)}>
        {(Object.keys(SPEED_WINDOWS) as SpeedWindow[]).map((key) => <option key={key} value={key}>{t(WINDOW_LABELS[key])}</option>)}
      </select>
    </label>
    <label>{t('Kind')}
      <select value={speed.kind} onChange={(event) => speed.setKind(event.target.value)}>
        <option value="">{t('All kinds')}</option>
        {speed.kinds.map((kind) => <option key={kind} value={kind}>{t(speedKindLabel({ kind }))}</option>)}
      </select>
    </label>
    <button type="button" className="jini-button" onClick={() => speed.query.refetch()} disabled={speed.query.isFetching}>{t('Refresh')}</button>
  </div>;
}

interface ReportProps {
  t: Translate;
  locale: string | undefined;
  read: SpeedReader;
  speed: SpeedController;
  useSlowestExamplesHook: typeof useSlowestExamples;
}

function SpeedEmpty({ t, recording }: { t: Translate; recording: boolean }) {
  return <>
    <p>{t(recording ? 'Nothing was measured in this time window.' : 'Speed recording is off.')}</p>
    <p className="jini-field-hint">{t(recording
      ? 'Use the site for a moment, then refresh, or choose a longer time window.'
      : 'Turn on local trace recording for this server, then use the site for a few minutes. Times appear here.')}</p>
  </>;
}

function SpeedReport(props: ReportProps) {
  const { t, speed } = props;
  if (speed.rows.length === 0) return <SpeedEmpty t={t} recording={speed.query.data?.recording !== false} />;
  return <>
    <div className="jini-observability-queries-scroll">
      <table className="jini-observability-speed-table">
        <thead><tr>{COLUMNS.map((column) => <th key={column} scope="col">{t(column)}</th>)}</tr></thead>
        <tbody>{speed.rows.map((row) => <SpeedRow key={`${row.kind} ${row.name}`} row={row} {...props} />)}</tbody>
      </table>
    </div>
    {speed.query.data?.truncated ? <p className="jini-field-hint">{t('Only the slowest entries are shown.')}</p> : null}
  </>;
}

function SpeedRow({ row, ...props }: ReportProps & { row: TraceTimingRow }) {
  const { t, locale, speed } = props;
  const open = speed.open?.kind === row.kind && speed.open.name === row.name;
  const time = (ms: number) => formatDuration({ ms, locale });
  return <Fragment>
    <tr>
      <th scope="row"><button type="button" className="jini-observability-speed-name" aria-expanded={open} onClick={() => speed.toggle(row)}>{row.name}</button></th>
      <td>{t(speedKindLabel({ kind: row.kind }))}</td>
      <td>{row.count}</td>
      <td>{time(row.p50Ms)}</td>
      <td>{time(row.p95Ms)}</td>
      <td>{time(row.maxMs)}</td>
      <td className={row.failed > 0 ? 'jini-observability-speed-failed' : undefined}>{row.failed}</td>
    </tr>
    {open ? <tr><td colSpan={COLUMNS.length}><SlowestExamples {...props} group={{ kind: row.kind, name: row.name }} /></td></tr> : null}
  </Fragment>;
}

function SlowestExamples({ t, locale, read, speed, group, useSlowestExamplesHook }: ReportProps & { group: SpeedGroup }) {
  const query = useSlowestExamplesHook({ read, group, window: speed.window });
  if (query.error) return <p className="jini-observability-alert" role="alert">{speedErrorText({ error: query.error })}</p>;
  if (!query.data) return <p role="status">{t('Loading…')}</p>;
  if (query.data.length === 0) return <p>{t('No examples were found for this time window.')}</p>;
  return <ol className="jini-observability-speed-examples" aria-label={t('Slowest examples')}>
    {query.data.map((example, index) => <SlowExample key={`${example.at} ${index}`} example={example} t={t} locale={locale} />)}
  </ol>;
}

/** One recorded run: its time, when it ran, how it ended and the measurements stored with it. */
function SlowExample({ example, t, locale }: { example: TraceTimingExample; t: Translate; locale: string | undefined }) {
  const at = new Date(example.at).toISOString();
  const details = Object.entries(example.attributes).map(([key, value]) => `${key}: ${value}`).join(', ');
  return <li>
    <span>{formatDuration({ ms: example.durationMs, locale })}</span>{' '}
    <time dateTime={at}>{formatToolGapTime({ at, locale })}</time>
    {example.failed ? <span className="jini-observability-error-pill">{t('Failed')}</span> : null}
    {example.outcome ? <span className="jini-observability-error-pill">{example.outcome}</span> : null}
    {details ? <p className="jini-field-hint">{details}</p> : null}
  </li>;
}
