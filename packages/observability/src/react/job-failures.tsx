/** @file The job names with failures, under the job counts. A row opens onto why it failed. */
import type { JobFailuresRow } from '@jini-ai/core/contracts/observability-module';
import { DetailView, Drill } from './drill.js';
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

export function JobFailures({ context, rows, retry }: { context: Context; rows: readonly JobFailuresRow[]; retry: () => void }) {
  return (
    <Drill<JobFailuresRow>
      find={{ list: 'jobs/counts', rows, keyOf: jobFailureKey }}
      list={open => (
        <RowList<JobFailuresRow> state={{ value: { rows, truncated: false }, loading: false, retry }} context={context}
          specs={failureColumns(columnContext(context))} rowKey={jobFailureKey} onOpenRow={open}
          text={{ caption: 'Failures by job', empty: 'No jobs failed in this time range.' }} />
      )}
      detail={(opened, close) => <Opened key={opened.name} context={context} close={close}
        row={rows.find(row => row.name === opened.name) ?? opened} />}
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
