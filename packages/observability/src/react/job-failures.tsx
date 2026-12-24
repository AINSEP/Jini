/** @file The job names with failures, under the job counts. A row opens onto why it failed. */
import type { JobFailuresRow } from '@jini-ai/core/contracts/observability-module';
import { DetailView, Drill, UnavailableDetail } from './drill.js';
import { FailureWhy } from './failure-why.js';
import { formatTime, type ColumnSpec } from './model.js';
import { RowList, columnContext, type Context } from './row-list.js';
import type { ColumnContext } from './columns.js';

export const jobFailureKey = (row: { name: string }) => row.name;

function failureColumns({ translate, locale }: ColumnContext): readonly ColumnSpec<JobFailuresRow>[] {
  return [
    { label: 'Job', primary: true, value: row => row.name },
    { label: 'Failed', unit: 'count', emphasis: 'failures', primary: true, value: row => row.failed },
    { label: 'Ended', unit: 'count', value: row => row.runs },
    { label: 'Last failed', value: row => formatTime({ at: row.failure.lastFailedAt, locale }), order: row => row.failure.lastFailedAt },
    { label: 'Now', underName: true, tone: row => (row.failure.stillFailing ? 'problem' as const : undefined),
      value: row => translate(row.failure.stillFailing ? 'still failing' : 'recovered') },
  ];
}

export function JobFailures({ context, rows, retry, loading, truncated }: { context: Context; rows: readonly JobFailuresRow[]; retry: () => void; loading: boolean; truncated?: boolean }) {
  return (
    <Drill<JobFailuresRow>
      scope={context.scope}
      find={{ list: 'jobs/counts', rows: loading ? undefined : rows, keyOf: jobFailureKey }}
      list={open => (rows.length === 0 && !truncated ? null :
        <RowList<JobFailuresRow> state={{ value: { rows, truncated: truncated ?? false }, loading, retry }} context={context}
          specs={failureColumns(columnContext(context))} rowKey={jobFailureKey} onOpenRow={open}
          text={{ caption: 'Failures by job', empty: 'No jobs failed in this time range.' }} />
      )}
      detail={(opened, close, active) => {
        const row = loading ? undefined : rows?.find(candidate => jobFailureKey(candidate) === jobFailureKey(opened)) ?? (active ? opened : undefined);
        return row === undefined
          ? <UnavailableDetail title={opened.name} close={close} loading={loading} translate={context.slots.translate} />
          : <Opened key={jobFailureKey(opened)} context={context} close={close} row={row} />;
      }}
    />
  );
}

function Opened({ context, row, close }: { context: Context; row: JobFailuresRow; close: () => void }) {
  const { name, runs, failed, failure } = row;
  return (
    <DetailView back="Back to the list" title={name} close={close} translate={context.slots.translate}>
      <FailureWhy context={context} subject={{ kind: 'job', name, runs, failed, failure }} />
    </DetailView>
  );
}
