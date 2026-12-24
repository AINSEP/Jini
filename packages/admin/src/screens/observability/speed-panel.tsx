import { Fragment, useState } from 'react';

import type { TimedTraceSpan, TraceTimingExample, TraceTimingRow } from '@jini-ai/core/contracts/observability';
import { type Translate } from '@jini-ai/core/text';

import { useSlowestExamples, useSpeed, useTraceSteps, type SpeedGroup, type SpeedReport } from './hooks/use-speed.hooks.js';
import { formatDuration, sortRows, spanDepths, speedKindLabel, type TimingColumn, type TraceScope } from './speed-rules.js';
import { formatToolGapTime } from './tool-gaps-rules.js';
import { TraceLoad } from './trace-load.js';
import type { TracePort } from './trace-port.js';

const COLUMNS: readonly { key: TimingColumn; label: string }[] = [
  { key: 'name', label: 'Name' }, { key: 'kind', label: 'Kind' }, { key: 'count', label: 'Count' },
  { key: 'failed', label: 'Failures' }, { key: 'p50Ms', label: 'P50' }, { key: 'p90Ms', label: 'P90' },
  { key: 'p95Ms', label: 'P95' }, { key: 'p99Ms', label: 'P99' }, { key: 'maxMs', label: 'Slowest' },
];

interface SpeedPanelProps {
  t: Translate;
  /** The tab's name, which also names the region. */
  label: string;
  read: TracePort;
  kinds: readonly string[];
  scope: TraceScope;
  locale?: string | undefined;
  useSpeedHook?: typeof useSpeed;
}

/** How long one group of work takes; rows open into their slowest examples and each one's steps. */
export function SpeedPanel({ t, label, read, kinds, scope, locale, useSpeedHook = useSpeed }: SpeedPanelProps) {
  const speed = useSpeedHook({ read, kinds, scope });
  return <section className="jini-settings-section jini-observability-errors" aria-label={t(label)}>
    {kinds.length > 1 ? <KindFilter t={t} kinds={kinds} speed={speed} /> : null}
    <TraceLoad t={t} query={speed.query}>
      {(report: SpeedReport) => <Report t={t} locale={locale} read={read} scope={scope} speed={speed} report={report} withKind={kinds.length > 1} />}
    </TraceLoad>
  </section>;
}

type SpeedController = ReturnType<typeof useSpeed>;

function KindFilter({ t, kinds, speed }: { t: Translate; kinds: readonly string[]; speed: SpeedController }) {
  return <div className="jini-observability-speed-filters">
    <label>{t('Kind')}
      <select value={speed.kind} onChange={(event) => speed.setKind(event.target.value)}>
        <option value="">{t('All kinds')}</option>
        {kinds.map((kind) => <option key={kind} value={kind}>{t(speedKindLabel({ kind }))}</option>)}
      </select>
    </label>
  </div>;
}

interface RowContext {
  t: Translate;
  locale: string | undefined;
  read: TracePort;
  scope: TraceScope;
  speed: SpeedController;
  withKind: boolean;
}

function Empty({ t, recording }: { t: Translate; recording: boolean }) {
  return <>
    <p>{t(recording ? 'Nothing was measured in this time window.' : 'Speed recording is off.')}</p>
    <p className="jini-field-hint">{t(recording
      ? 'Use the site for a moment, then refresh, or choose a longer time window.'
      : 'Turn on local trace recording for this server, then use the site for a few minutes. Times appear here.')}</p>
  </>;
}

function Partial({ t, truncated }: { t: Translate; truncated: boolean }) {
  return truncated ? <p className="jini-field-hint">{t('This is a partial view: some recorded data was left out of these numbers.')}</p> : null;
}

function Report({ report, ...context }: RowContext & { report: SpeedReport }) {
  const { t, locale, speed, withKind } = context;
  if (speed.rows.length === 0) return <><Empty t={t} recording={report.recording !== false} /><Partial t={t} truncated={report.truncated} /></>;
  const columns = COLUMNS.filter((column) => withKind || column.key !== 'kind');
  return <>
    <div className="jini-observability-queries-scroll">
      <table className="jini-observability-speed-table">
        <thead><tr>{columns.map(({ key, label }) => <SortHeader key={key} label={t(label)} active={speed.sort.column === key}
          descending={speed.sort.descending} onSort={() => speed.sortBy(key)} />)}</tr></thead>
        <tbody>{sortRows({ rows: speed.rows, sort: speed.sort, locale }).map((row) => <SpeedRow key={`${row.kind} ${row.name}`} row={row} span={columns.length} {...context} />)}</tbody>
      </table>
    </div>
    <Partial t={t} truncated={report.truncated} />
  </>;
}

function SortHeader({ label, active, descending, onSort }: { label: string; active: boolean; descending: boolean; onSort: () => void }) {
  const direction = descending ? 'descending' : 'ascending';
  return <th scope="col" {...(active ? { 'aria-sort': direction } : {})}>
    <button type="button" className="jini-observability-speed-sort" onClick={onSort}>
      {label}{active ? <span aria-hidden="true">{descending ? ' ↓' : ' ↑'}</span> : null}
    </button>
  </th>;
}

function SpeedRow({ row, span, ...context }: RowContext & { row: TraceTimingRow; span: number }) {
  const { t, locale, speed, withKind } = context;
  const open = speed.open?.kind === row.kind && speed.open.name === row.name;
  const time = (ms: number) => formatDuration({ ms, locale });
  return <Fragment>
    <tr>
      <th scope="row"><button type="button" className="jini-observability-speed-name" aria-expanded={open} onClick={() => speed.toggle(row)}>{row.name}</button></th>
      {withKind ? <td>{t(speedKindLabel({ kind: row.kind }))}</td> : null}
      <td>{row.count}</td>
      <td className={row.failed > 0 ? 'jini-observability-speed-failed' : undefined}>{row.failed}</td>
      <td>{time(row.p50Ms)}</td>
      <td>{time(row.p90Ms)}</td>
      <td>{time(row.p95Ms)}</td>
      <td>{time(row.p99Ms)}</td>
      <td>{time(row.maxMs)}</td>
    </tr>
    {open ? <tr><td colSpan={span}><SlowestExamples {...context} group={{ kind: row.kind, name: row.name }} /></td></tr> : null}
  </Fragment>;
}

function SlowestExamples({ t, locale, read, scope, group, useSlowestExamplesHook = useSlowestExamples }: RowContext & { group: SpeedGroup; useSlowestExamplesHook?: typeof useSlowestExamples }) {
  const query = useSlowestExamplesHook({ read, group, scope });
  return <TraceLoad t={t} query={query}>
    {(examples: readonly TraceTimingExample[]) => examples.length === 0
      ? <p>{t('No examples were found for this time window.')}</p>
      : <ol className="jini-observability-speed-examples" aria-label={t('Slowest examples')}>
        {examples.map((example, index) => <SlowExample key={`${example.at} ${index}`} example={example} t={t} locale={locale} read={read} />)}
      </ol>}
  </TraceLoad>;
}

/** One recorded run: its time, when it ran, how it ended and the measurements stored with it. */
function SlowExample({ example, t, locale, read }: { example: TraceTimingExample; t: Translate; locale: string | undefined; read: TracePort }) {
  const [open, setOpen] = useState(false);
  const at = new Date(example.at).toISOString();
  const details = Object.entries(example.attributes).map(([key, value]) => `${key}: ${value}`).join(', ');
  const { readTraceSpans } = read;
  const { traceId } = example;
  return <li>
    <span>{formatDuration({ ms: example.durationMs, locale })}</span>{' '}
    <time dateTime={at}>{formatToolGapTime({ at, locale })}</time>
    {example.failed ? <span className="jini-observability-error-pill">{t('Failed')}</span> : null}
    {example.outcome ? <span className="jini-observability-error-pill">{example.outcome}</span> : null}
    {details ? <p className="jini-field-hint">{details}</p> : null}
    {readTraceSpans && traceId ? <>
      <button type="button" className="jini-button" aria-expanded={open} onClick={() => setOpen(!open)}>{t('Steps')}</button>
      {open ? <Steps t={t} locale={locale} read={readTraceSpans} traceId={traceId} /> : null}
    </> : null}
  </li>;
}

function Steps({ t, locale, read, traceId, useTraceStepsHook = useTraceSteps }: { t: Translate; locale: string | undefined; read: NonNullable<TracePort['readTraceSpans']>; traceId: string; useTraceStepsHook?: typeof useTraceSteps }) {
  const query = useTraceStepsHook({ read, traceId });
  return <TraceLoad t={t} query={query}>
    {({ spans, truncated }: { spans: readonly TimedTraceSpan[]; truncated: boolean }) => <>
      {spans.length === 0 ? <p>{t('No steps were recorded for this example.')}</p> : <StepList t={t} locale={locale} spans={spans} />}
      {truncated ? <p className="jini-field-hint">{t('Only the first steps are shown.')}</p> : null}
    </>}
  </TraceLoad>;
}

function StepList({ t, locale, spans }: { t: Translate; locale: string | undefined; spans: readonly TimedTraceSpan[] }) {
  const depths = spanDepths({ spans });
  return <ol className="jini-observability-steps" aria-label={t('Steps')}>
    {[...spans].sort((a, b) => a.startedAt - b.startedAt).map((span) => <li key={span.spanId} style={{ paddingInlineStart: `${Math.min(depths.get(span.spanId) ?? 0, 6) * 16}px` }}>
      <span>{span.name}</span>{' '}
      <span className="jini-field-hint">{t(speedKindLabel({ kind: span.kind }))}</span>{' '}
      <span>{span.durationMs === null ? t('Still running') : formatDuration({ ms: span.durationMs, locale })}</span>
      {span.failed ? <span className="jini-observability-error-pill">{t('Failed')}</span> : null}
    </li>)}
  </ol>;
}
