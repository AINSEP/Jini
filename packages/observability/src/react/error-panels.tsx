/** @file An error table, and the stored errors of the group opened from it, each with its stack. */
import { useEffect, useRef, useState } from 'react';
import type { ErrorGroupRow, ErrorOccurrenceRow, ObservabilityRows } from '@jini-ai/core/contracts/observability-module';
import { place, titleOf } from './columns.js';
import { formatTime, type ColumnSpec } from './model.js';
import { Failure, RowList, timeQuery, type Context, type ListText } from './row-list.js';
import { useRead, type ReadHooked, type ReadState } from './use-read.js';

const LISTED = 20;

export function ErrorList({ context, state, specs, text }: {
  context: Context;
  state: ReadState<ObservabilityRows<ErrorGroupRow>>;
  specs: readonly ColumnSpec<ErrorGroupRow>[];
  text: ListText;
}) {
  const [opened, setOpened] = useState<ErrorGroupRow>();
  // The table stays mounted while hidden, so it keeps its order, and focus goes back where it was.
  const returnTo = useRef<HTMLElement | null>(null);
  useEffect(() => { if (opened === undefined) returnTo.current?.focus(); }, [opened]);
  const open = (row: ErrorGroupRow) => {
    returnTo.current = document.activeElement as HTMLElement | null;
    setOpened(row);
  };
  return (
    <>
      <div hidden={opened !== undefined}>
        <RowList state={state} context={context} specs={specs} rowKey={row => row.groupId} text={text}
          {...(context.data.readErrorOccurrences === undefined ? {} : { onOpenRow: open })} />
      </div>
      {opened === undefined ? null
        : <Occurrences key={opened.groupId} context={context} group={opened} close={() => setOpened(undefined)} />}
    </>
  );
}

function Occurrences({ context, group, close, useReadHook = useRead }: ReadHooked & { context: Context; group: ErrorGroupRow; close: () => void }) {
  const { translate } = context.slots;
  const back = useRef<HTMLButtonElement>(null);
  useEffect(() => { back.current?.focus(); }, []);
  const state = useReadHook(
    () => context.data.readErrorOccurrences!({ ...timeQuery(context.scope), limit: LISTED, groupId: group.groupId }),
    context.scope,
  );
  const where = place(group.location);
  return (
    <section className="jini-obs-occurrences">
      <button ref={back} type="button" className="jini-obs-button" onClick={close}>{translate('Back to errors')}</button>
      <h3 className="jini-obs-heading">{titleOf(group.type, group.message)}</h3>
      {where === null ? null : <p className="jini-obs-note">{where}</p>}
      <OccurrenceList state={state} context={context} />
    </section>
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
    </details>
  );
}
