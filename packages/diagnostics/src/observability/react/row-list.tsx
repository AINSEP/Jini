/** @file What the module's own panels share: one read shown as a table, and its failure. */
import { useState, type ReactNode } from 'react';
import type { ObservabilityPanelContext, ObservabilityRows } from '@jini-ai/core/contracts/observability-module';
import type { ColumnContext } from './columns.js';
import { firstSort, nextSort, tableView, type ColumnSpec, type ReadFailure, type Sort } from './model.js';
import type { ReadState } from './use-read.js';

export type Context = ObservabilityPanelContext<ReactNode>;

export function Failure({ failure, retry, translate }: { failure: ReadFailure; retry: () => void; translate: (key: string) => string }) {
  return (
    <div role="alert" className="jini-obs-failure">
      <p>{failure.message}</p>
      <dl>
        <dt>{translate('Error code')}</dt><dd>{failure.code}</dd>
        {failure.errorId === undefined || failure.message.includes(failure.errorId) ? null : <><dt>{translate('Error id')}</dt><dd>{failure.errorId}</dd></>}
      </dl>
      <button type="button" className="jini-obs-button" onClick={retry}>{translate('Retry')}</button>
    </div>
  );
}

export interface ListText {
  readonly caption: string;
  /** When nothing happened in the time range. */
  readonly empty: string;
}

/** One quiet line under a table: whether it was recorded, and whether all of it is here. */
function statusOf({ recording, truncated }: { recording?: boolean | undefined; truncated: boolean }, translate: (key: string) => string): string {
  const notes = [
    ...(recording === undefined ? [] : [translate(recording ? 'Recording is on.' : 'Recording is off.')]),
    ...(truncated ? [translate('There are more rows than are shown here.')] : []),
  ];
  return notes.join(' ');
}

export function RowList<Row>({ state, specs, rowKey, text, context, onOpenRow }: {
  state: ReadState<ObservabilityRows<Row>>;
  specs: readonly ColumnSpec<Row>[];
  rowKey: (row: Row) => string;
  text: ListText;
  context: Context;
  /** Gives every row's name a button. */
  onOpenRow?: (row: Row) => void;
}) {
  const { translate, Table } = context.slots;
  const [sort, setSort] = useState<Sort | undefined>(() => firstSort(specs));
  const { value, error, loading, retry } = state;
  if (error !== undefined) return <Failure failure={error} retry={retry} translate={translate} />;
  if (value === undefined) return <p role="status" className="jini-obs-empty">{translate('Loading')}</p>;
  const view = tableView({ rows: value.rows, specs, translate, truncated: value.truncated }, { sort, rowKey });
  const status = statusOf(value, translate);
  return (
    <div aria-busy={loading}>
      <Table
        caption={translate(text.caption)}
        data={view.data}
        columns={view.columns}
        {...(view.rowKeys === undefined ? {} : { rowKeys: view.rowKeys })}
        {...(onOpenRow === undefined ? {} : { onOpenRow: (index: number) => {
          const row = value.rows.find(candidate => rowKey(candidate) === view.rowKeys![index]);
          if (row !== undefined) onOpenRow(row);
        } })}
        mark={view.mark}
        emptyText={translate(value.recording === false ? 'Nothing was recorded, because recording is off.' : text.empty)}
        {...(context.locale === undefined ? {} : { locale: context.locale })}
        {...(sort === undefined ? {} : { sort })}
        onSort={column => setSort(current => nextSort(current, column, specs))}
      />
      {status === '' ? null : <p className="jini-obs-status">{status}</p>}
    </div>
  );
}

export const columnContext = ({ slots, locale }: Context): ColumnContext => ({ translate: slots.translate, locale });
const ROWS = 200;

export function timeQuery({ since, until, appVersion }: Context['scope']) {
  return { since, limit: ROWS, ...(until === undefined ? {} : { until }), ...(appVersion === undefined ? {} : { appVersion }) };
}
