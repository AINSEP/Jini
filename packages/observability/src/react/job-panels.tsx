/** @file Background jobs: how many wait, run and fail, then each attempt. The counts come from the
 * totals read, never from the listed rows, which a row limit cuts. */
import type { ObservabilityCardProps, JobTotals } from '@jini-ai/core/contracts/observability-module';
import { useState, type ReactNode } from 'react';
import type { JobRunState } from '@jini-ai/core/contracts/observability-module';
import { jobColumns } from './columns-system.js';
import { Choice, NOTHING_MATCHES, useWorthFiltering, type WorthFilteringHooked } from './filters.js';
import { JobFailures } from './job-failures.js';
import { formatTime } from './model.js';
import { Failure, RowList, columnContext, timeQuery, type Context } from './row-list.js';
import { useRead, type ReadHooked } from './use-read.js';

type Card = ObservabilityCardProps<ReactNode>;

function cardsOf(totals: JobTotals, { slots: { translate }, locale }: Context): readonly Card[] {
  const count = (title: string, value: number | null, bad?: 'warning' | 'problem'): Card =>
    ({ title: translate(title), figure: { value, unit: 'count' }, ...(bad !== undefined && (value ?? 0) > 0 ? { tone: bad } : {}) });
  const { oldestQueuedAt } = totals;
  const since = oldestQueuedAt === null ? {} : { note: `${translate('Oldest since')} ${formatTime({ at: oldestQueuedAt, locale })}` };
  return [
    { ...count('Waiting', totals.queued), ...since },
    count('Running', totals.running),
    count('Stuck', totals.stuck, 'warning'),
    count('Succeeded', totals.succeeded),
    count('Failed', totals.failed, 'problem'),
    count('Canceled', totals.canceled),
    count('Interrupted', totals.interrupted, 'warning'),
  ];
}

function statusOf({ recording, truncated, endedSampled }: JobTotals, translate: (key: string) => string): string {
  return [
    ...(recording === false ? [translate('Recording is off.')] : []),
    ...(truncated ? [translate('There are too many jobs to count, so waiting, running and stuck are at least these.')] : []),
    ...(endedSampled ? [translate('Ended job counts use a sample of the newest reports.')] : []),
  ].join(' ');
}

/** Nothing to count, nothing to say about the counts and no failing name. */
function nothingCounted({ failures, failuresTruncated }: JobTotals, cards: readonly Card[], status: string): boolean {
  return cards.length === 0 && status === '' && !failures?.length && !failuresTruncated;
}

const NO_JOB_FAILURES: NonNullable<JobTotals['failures']> = [];

export function JobCounts(context: Context & ReadHooked) {
  const { useReadHook = useRead } = context;
  const { translate, Card } = context.slots;
  // The backlog has no row limit, so the query's is left out.
  const { limit: _, ...query } = timeQuery(context.scope);
  const { value, error, retry, loading } = useReadHook(() => context.data.readJobTotals!(query), context.scope);
  if (error !== undefined) return <Failure failure={error} retry={retry} translate={translate} />;
  if (value === undefined) return <p role="status" className="jini-obs-empty">{translate('Loading')}</p>;
  const status = statusOf(value, translate);
  // An empty figure says nothing: zero, or a count the store cannot tell.
  const cards = cardsOf(value, context).filter(card => Boolean(card.figure?.value));
  // With the list below, its own empty line is the one line this screen needs.
  if (nothingCounted(value, cards, status)) {
    return context.data.readJobs === undefined ? <p className="jini-obs-empty">{translate('No jobs in this time range.')}</p> : null;
  }
  return (
    <>
      <div className="jini-obs-cards">{cards.map(card => <Card key={card.title} {...card} />)}</div>
      {status === '' ? null : <p className="jini-obs-status">{status}</p>}
      <JobFailures context={context} rows={value.failures ?? NO_JOB_FAILURES} retry={retry} loading={loading} truncated={value.failuresTruncated === true} />
    </>
  );
}

/** Every state, not those of the listed rows: the newest jobs may all have succeeded. */
const JOB_STATES = Object.keys({
  queued: true, running: true, succeeded: true, failed: true, canceled: true, interrupted: true,
} satisfies Record<JobRunState, true>);

export function JobRuns(context: Context & ReadHooked & WorthFilteringHooked) {
  const { useReadHook = useRead, useWorthFilteringHook = useWorthFiltering } = context;
  const { translate } = context.slots;
  const [picked, setPicked] = useState('');
  const state = useReadHook(() => context.data.readJobs!(
    { ...timeQuery(context.scope), ...(picked === '' ? {} : { states: [picked as JobRunState] }) },
  ), context.scope, picked);
  const worth = useWorthFilteringHook(state, picked !== '');
  return (
    <>
      <div className="jini-obs-filters">
        {worth ? <Choice label="State" all="All states" picked={picked} pick={setPicked} found={JOB_STATES}
          translate={translate} text={translate} /> : null}
      </div>
      <RowList state={state} context={context} specs={jobColumns(columnContext(context))} rowKey={row => `${row.jobId}/${row.attempt}`}
        text={{ caption: 'Jobs', empty: picked === '' ? 'No jobs in this time range.' : NOTHING_MATCHES }} />
    </>
  );
}
