/** @file An error table, and the stored errors of the group opened from it, each with its stack. */
import type { ErrorGroupRow, ErrorOccurrenceRow, ObservabilityRows } from '@jini-ai/core/contracts/observability-module';
import { place, titleOf } from './columns.js';
import { DetailView, Drill } from './drill.js';
import { formatTime, type ColumnSpec } from './model.js';
import { Failure, RowList, timeQuery, type Context, type ListText } from './row-list.js';
import { StepsToggle } from './trace-steps.js';
import { useRead, type ReadHooked, type ReadState } from './use-read.js';

const LISTED = 20;

export function ErrorList({ context, state, specs, text }: {
  context: Context;
  state: ReadState<ObservabilityRows<ErrorGroupRow>>;
  specs: readonly ColumnSpec<ErrorGroupRow>[];
  text: ListText;
}) {
  return (
    <Drill<ErrorGroupRow>
      list={open => <RowList state={state} context={context} specs={specs} rowKey={row => row.groupId} text={text}
        {...(context.data.readErrorOccurrences === undefined ? {} : { onOpenRow: open })} />}
      detail={(group, close) => <Occurrences key={group.groupId} context={context} group={group} close={close} />}
    />
  );
}

function Occurrences({ context, group, close, useReadHook = useRead }: ReadHooked & { context: Context; group: ErrorGroupRow; close: () => void }) {
  const { translate } = context.slots;
  const state = useReadHook(
    () => context.data.readErrorOccurrences!({ ...timeQuery(context.scope), limit: LISTED, groupId: group.groupId }),
    context.scope,
  );
  return (
    <DetailView back="Back to errors" title={titleOf(group.type, group.message)} note={place(group.location)} close={close}
      translate={translate}>
      <OccurrenceList state={state} context={context} />
    </DetailView>
  );
}

function OccurrenceList({ state, context }: { state: ReadState<ObservabilityRows<ErrorOccurrenceRow>>; context: Context }) {
  const { translate } = context.slots;
  const { value, error, retry } = state;
  if (error !== undefined) return <Failure failure={error} retry={retry} translate={translate} />;
  if (value === undefined) return <p role="status" className="jini-obs-empty">{translate('Loading')}</p>;
  if (value.rows.length === 0) return <p className="jini-obs-empty">{translate('This error did not happen in this time range.')}</p>;
  return (
    <>
      {value.rows.map((row, index) => <Occurrence key={row.errorId} row={row} context={context} open={index === 0} />)}
      {value.truncated ? <p className="jini-obs-status">{translate('There are more rows than are shown here.')}</p> : null}
    </>
  );
}

function Occurrence({ row, context, open }: { row: ErrorOccurrenceRow; context: Context; open: boolean }) {
  const { translate } = context.slots;
  // A stack usually opens with the message; saying it twice helps nobody.
  const message = row.message !== null && row.stack?.includes(row.message) === true ? null : row.message;
  return (
    <details className="jini-obs-occurrence" open={open}>
      <summary>
        <span>{formatTime({ at: row.at, locale: context.locale })}</span>
        {row.appVersion === null ? null : <span>{`${translate('Version')} ${row.appVersion}`}</span>}
      </summary>
      {message === null ? null : <p>{message}</p>}
      {row.stack === null ? <p>{translate('No stack was stored.')}</p> : <pre tabIndex={0}>{row.stack}</pre>}
      <dl>
        <dt>{translate('Operation')}</dt><dd>{row.operation}</dd>
        {row.traceId === null ? null : <><dt>{translate('Trace id')}</dt><dd>{row.traceId}</dd></>}
        <dt>{translate('Error id')}</dt><dd>{row.errorId}</dd>
      </dl>
      <StepsToggle context={context} traceId={row.traceId} />
    </details>
  );
}
